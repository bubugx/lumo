use super::*;
use std::collections::VecDeque;
use tokio::io::{AsyncRead, AsyncReadExt};

pub(super) async fn wait_ready(
    mut ready: watch::Receiver<bool>,
    mut stop: watch::Receiver<bool>,
    timeout: Duration,
) -> Result<(), String> {
    tokio::time::timeout(timeout, async {
        loop {
            if *stop.borrow() {
                return Err("编辑器进程在就绪前退出，请重新打开；启动日志已保留".into());
            }
            if *ready.borrow() {
                return Ok(());
            }
            tokio::select! {
                result = ready.changed() => { result.map_err(|_| "编辑器就绪连接已关闭")?; }
                result = stop.changed() => { result.map_err(|_| "编辑器启动已取消")?; }
            }
        }
    })
    .await
    .map_err(|_| "编辑器服务已启动，但扩展连接超时，请重试；启动日志已保留".to_owned())?
}

pub(super) struct Output {
    path: PathBuf,
    bytes: Mutex<VecDeque<u8>>,
    secrets: Vec<String>,
}
impl Output {
    pub(super) fn new(path: PathBuf, secrets: Vec<String>) -> Arc<Self> {
        Arc::new(Self {
            path,
            bytes: Mutex::new(VecDeque::new()),
            secrets,
        })
    }
    fn append(&self, bytes: &[u8]) {
        let mut output = self.bytes.lock().unwrap();
        output.extend(bytes);
        let excess = output.len().saturating_sub(64 * 1024);
        output.drain(..excess);
    }
    pub(super) fn capture(self: &Arc<Self>, mut stream: impl AsyncRead + Unpin + Send + 'static) {
        let output = self.clone();
        tokio::spawn(async move {
            let mut buffer = [0; 4096];
            while let Ok(size) = stream.read(&mut buffer).await {
                if size == 0 {
                    break;
                }
                output.append(&buffer[..size]);
            }
        });
    }
    pub(super) async fn save(&self) {
        let mut text = {
            let bytes = self.bytes.lock().unwrap();
            String::from_utf8_lossy(&bytes.iter().copied().collect::<Vec<_>>()).into_owned()
        };
        for secret in &self.secrets {
            if !secret.is_empty() {
                text = text.replace(secret, "[redacted]");
            }
        }
        let _ = tokio::fs::write(&self.path, text).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn readiness_handles_early_events_timeout_and_process_exit() {
        let (ready, _) = watch::channel(false);
        let (stop, _) = watch::channel(false);
        assert!(wait_ready(
            ready.subscribe(),
            stop.subscribe(),
            Duration::from_millis(5)
        )
        .await
        .unwrap_err()
        .contains("连接超时"));
        ready.send_replace(true);
        assert!(wait_ready(
            ready.subscribe(),
            stop.subscribe(),
            Duration::from_millis(5)
        )
        .await
        .is_ok());
        stop.send_replace(true);
        assert!(wait_ready(
            ready.subscribe(),
            stop.subscribe(),
            Duration::from_millis(5)
        )
        .await
        .unwrap_err()
        .contains("就绪前退出"));
    }
    #[tokio::test]
    async fn startup_log_is_bounded_and_redacts_credentials() {
        let file = std::env::temp_dir().join(format!("lumo-editor-log-{}", uuid::Uuid::new_v4()));
        let output = Output::new(file.clone(), vec!["private-token".into()]);
        output.append(&vec![b'x'; 100_000]);
        output.append(b" failure private-token");
        output.save().await;
        let text = tokio::fs::read_to_string(&file).await.unwrap();
        assert!(text.len() <= 64 * 1024);
        assert!(text.ends_with("failure [redacted]"));
        assert!(!text.contains("private-token"));
        let _ = tokio::fs::remove_file(file).await;
    }
}
