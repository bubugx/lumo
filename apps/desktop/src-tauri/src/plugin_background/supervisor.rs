use super::{bridge, enabled_plugin, executable, Request};
use base64::Engine;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    os::{
        fd::OwnedFd,
        unix::{net::UnixStream, process::CommandExt},
    },
    path::Path,
    process::{Child, Command, ExitStatus, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::{mpsc, oneshot},
    task::JoinHandle,
};

const MAX_ACTIVE: usize = 16;
const OUTPUT_BYTES: usize = 64 * 1024;
const INPUT_BYTES: usize = 16 * 1024;

#[derive(Clone, Default)]
pub(crate) struct Processes(Arc<Mutex<Registry>>);

#[derive(Default)]
struct Registry {
    closed: bool,
    processes: HashMap<String, Process>,
}

#[derive(Default)]
struct Output {
    offset: u64,
    bytes: VecDeque<u8>,
}

struct Process {
    executable: String,
    child: Option<Child>,
    exit: Option<ExitStatus>,
    input: Option<(mpsc::Sender<String>, JoinHandle<()>)>,
    output: Arc<Mutex<Output>>,
    output_done: Option<oneshot::Sender<()>>,
    bridge_done: Option<oneshot::Sender<()>>,
}

impl Process {
    fn spawn(
        relative: &str,
        program: &Path,
        directory: &Path,
        handler: Option<bridge::Handler>,
    ) -> Result<Self, String> {
        let data = directory.join("process-data");
        fs::create_dir_all(&data).map_err(|e| e.to_string())?;
        let (host, child) = UnixStream::pair().map_err(|e| e.to_string())?;
        host.set_nonblocking(true).map_err(|e| e.to_string())?;
        let (mut read, mut write) = tokio::net::UnixStream::from_std(host)
            .map_err(|e| e.to_string())?
            .into_split();
        let stdio = |socket| Stdio::from(OwnedFd::from(socket));
        let mut command = Command::new(program);
        command
            .current_dir(program.parent().ok_or("后台进程目录无效")?)
            .env_clear()
            .envs(
                std::env::vars_os()
                    .filter(|(key, _)| ["HOME", "TMPDIR", "LANG"].iter().any(|name| key == *name)),
            )
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env("LUMO_PLUGIN_DATA_DIR", data)
            .stdin(stdio(child.try_clone().map_err(|e| e.to_string())?))
            .stdout(stdio(child.try_clone().map_err(|e| e.to_string())?))
            .stderr(stdio(child))
            .process_group(0);
        let channel = handler
            .map(|handler| bridge::attach(&mut command).map(|stream| (stream, handler)))
            .transpose()
            .map_err(|e| format!("无法创建后台进程的 Lumo 通道：{e}"))?;
        let child = command
            .spawn()
            .map_err(|e| format!("无法启动插件后台进程：{e}"))?;
        drop(command);
        let bridge_done = channel.map(|(stream, handler)| {
            let (done, closed) = oneshot::channel();
            tokio::spawn(bridge::serve(stream, handler, closed));
            done
        });
        let output = Arc::new(Mutex::new(Output::default()));
        let captured = output.clone();
        let (output_done, finished) = oneshot::channel();
        tokio::spawn(async move {
            let drain = async {
                let mut chunk = [0; 8192];
                while let Ok(size @ 1..) = read.read(&mut chunk).await {
                    let mut output = captured.lock().expect("process output lock");
                    let excess = (output.bytes.len() + size).saturating_sub(OUTPUT_BYTES);
                    output.offset += excess as u64;
                    output.bytes.drain(..excess);
                    output.bytes.extend(&chunk[..size]);
                }
            };
            tokio::pin!(drain);
            tokio::select! {
                () = &mut drain => {}
                _ = finished => {
                    // Flush buffered output without waiting on an inherited descriptor.
                    let _ = tokio::time::timeout(Duration::from_millis(250), drain).await;
                }
            }
        });
        let (send, mut receive) = mpsc::channel::<String>(8);
        let writer = tokio::spawn(async move {
            while let Some(text) = receive.recv().await {
                if write.write_all(text.as_bytes()).await.is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            executable: relative.into(),
            child: Some(child),
            exit: None,
            input: Some((send, writer)),
            output,
            output_done: Some(output_done),
            bridge_done,
        })
    }

    fn refresh(&mut self) -> Result<(), String> {
        let Some(child) = &self.child else {
            return Ok(());
        };
        // Observe exit without reaping: the unreaped leader reserves its PID
        // until any remaining members of its process group have been signalled.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let result = unsafe {
            libc::waitid(
                libc::P_PID,
                child.id(),
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if result == -1 {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::Interrupted {
                return Ok(());
            }
            return Err(error.to_string());
        }
        if unsafe { info.si_pid() } != 0 {
            self.finish()?;
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<(), String> {
        let Some(child) = &mut self.child else {
            return Ok(());
        };
        // Only this registry can reap the leader or signal its process group.
        if unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) } == -1 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error.to_string());
            }
        }
        self.exit = Some(child.wait().map_err(|e| e.to_string())?);
        self.child = None;
        self.output_done.take();
        self.bridge_done.take();
        if let Some((_, writer)) = self.input.take() {
            writer.abort();
        }
        Ok(())
    }

    fn status(&self) -> Value {
        let mut output = self.output.lock().expect("process output lock");
        json!({
            "state": if self.child.is_some() { "running" } else { "stopped" },
            "pid": self.child.as_ref().map(Child::id),
            "exitCode": self.exit.and_then(|status| status.code()),
            "outputBase64": base64::engine::general_purpose::STANDARD.encode(output.bytes.make_contiguous()),
            "outputOffset": output.offset,
        })
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if let Err(error) = self.finish() {
            eprintln!("[Lumo] Failed to stop plugin background process: {error}");
        }
    }
}

impl Processes {
    pub(super) fn start(
        &self,
        id: &str,
        relative: &str,
        program: &Path,
        directory: &Path,
        handler: Option<bridge::Handler>,
    ) -> Result<Value, String> {
        let mut registry = self.0.lock().expect("plugin process registry lock");
        if registry.closed {
            return Err("Lumo 正在退出".into());
        }
        if let Some(process) = registry.processes.get_mut(id) {
            if process.executable == relative {
                process.refresh()?;
                if process.child.is_some() {
                    return Ok(process.status());
                }
            } else {
                process.finish()?;
            }
        }
        if registry
            .processes
            .values()
            .filter(|p| p.child.is_some())
            .count()
            >= MAX_ACTIVE
        {
            return Err("正在运行的插件后台进程已达到上限".into());
        }
        let process = Process::spawn(relative, program, directory, handler)?;
        let pid = process.child.as_ref().expect("spawned process").id();
        let status = process.status();
        registry.processes.insert(id.into(), process);
        let registry = Arc::downgrade(&self.0);
        let id = id.to_owned();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(200)).await;
                let Some(registry) = registry.upgrade() else {
                    break;
                };
                let mut registry = registry.lock().expect("plugin process registry lock");
                let Some(process) = registry.processes.get_mut(&id) else {
                    break;
                };
                if process.child.as_ref().map(Child::id) != Some(pid) {
                    break;
                }
                if let Err(error) = process.refresh() {
                    eprintln!("[Lumo] Failed to check plugin background process: {error}");
                    break;
                }
                if process.child.is_none() {
                    break;
                }
            }
        });
        Ok(status)
    }

    pub(super) fn request(
        &self,
        id: &str,
        relative: &str,
        request: Request,
    ) -> Result<Value, String> {
        let mut registry = self.0.lock().expect("plugin process registry lock");
        let Some(process) = registry
            .processes
            .get_mut(id)
            .filter(|p| p.executable == relative)
        else {
            return if matches!(request, Request::Write { .. }) {
                Err("后台进程未运行".into())
            } else {
                Ok(
                    json!({"state":"stopped","pid":null,"exitCode":null,"outputBase64":"","outputOffset":0}),
                )
            };
        };
        process.refresh()?;
        if let Request::Write { text } = request {
            if text.len() > INPUT_BYTES {
                return Err("后台进程每次输入最多 16 KiB".into());
            }
            process
                .input
                .as_ref()
                .ok_or("后台进程未运行")?
                .0
                .try_send(text)
                .map_err(|error| match error {
                    mpsc::error::TrySendError::Full(_) => "后台进程输入繁忙，请重试",
                    mpsc::error::TrySendError::Closed(_) => "后台进程输入已关闭",
                })?;
            return Ok(Value::Null);
        }
        if matches!(request, Request::Stop) {
            process.finish()?;
        }
        Ok(process.status())
    }

    pub(crate) fn reconcile(&self, snapshot: &Value) {
        let mut registry = self.0.lock().expect("plugin process registry lock");
        registry.processes.retain(|id, process| {
            enabled_plugin(snapshot, id).and_then(executable).ok()
                == Some(process.executable.as_str())
        });
    }

    pub(crate) fn stop(&self, id: &str) {
        self.0
            .lock()
            .expect("plugin process registry lock")
            .processes
            .remove(id);
    }

    pub(crate) fn shutdown(&self) {
        let mut registry = self.0.lock().expect("plugin process registry lock");
        registry.closed = true;
        registry.processes.clear();
    }
}
