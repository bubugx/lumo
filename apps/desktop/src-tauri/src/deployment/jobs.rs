use super::*;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    time::{Duration, Instant},
};
const OUTPUT_LIMIT: usize = 512 * 1024;
const FILE_LIMIT: u64 = 128 * 1024 * 1024;
fn rowerr(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn start(
    root: &Path,
    db: &Connection,
    p: &str,
    session: &str,
    action: &str,
    a: &Value,
    agent: bool,
) -> Result<Value, String> {
    let server_id = super::id(a, "serverId")?;
    let command_id = text(a, "commandId", 160)?;
    let server = store::load(db, p, "deployment_servers", &server_id)?;
    let ctx = store::context(db, p, session)?;
    if agent {
        store::valid_session(root, session)?;
        if !ctx["servers"]
            .as_array()
            .is_some_and(|ss| ss.iter().any(|s| s["id"] == server_id))
        {
            return Err("服务器不在当前会话所选环境中；请用户选择部署环境".into());
        }
    }
    let script = match action {
        "inspect" => transport::inspect_script(&server),
        "exec" => text(a, "script", 128 * 1024)?.to_string(),
        "service" => transport::service_script(&server, a)?,
        "transfer" => {
            validate_transfer(a)?;
            String::new()
        }
        _ => return Err("操作无效".into()),
    };
    let timeout = a["timeoutSeconds"].as_u64().unwrap_or(600).clamp(5, 3600);
    let hash = format!("{:x}", Sha256::digest(format!("{action}:{}", a).as_bytes()));
    let mut conn = store::database(root, p)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(rowerr)?;
    let existing: Option<(String, String)> = tx
        .query_row(
            "SELECT id,hash FROM deployment_jobs WHERE plugin=?1 AND session=?2 AND command=?3",
            params![p, session, command_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(rowerr)?;
    if let Some((id, previous)) = existing {
        if hash != previous {
            return Err("commandId 已用于其他参数，请使用新 ID".into());
        }
        drop(tx);
        return store::job(db, p, &id, Some(session));
    }
    let count:i64=tx.query_row("SELECT count(*) FROM deployment_jobs WHERE status IN ('queued','running','cancelling')",[],|r|r.get(0)).map_err(rowerr)?;
    if count >= 6 {
        return Err("已有 6 个远端任务正在执行，请等待或取消后重试".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    tx.execute("INSERT INTO deployment_jobs(plugin,id,session,command,hash,server,environment,action,request,status,created) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'queued',?10)",params![p,id,session,command_id,hash,server_id,ctx["environment"]["id"].as_str().unwrap_or(""),action,a.to_string(),now()]).map_err(rowerr)?;
    tx.commit().map_err(rowerr)?;
    let (root, worker_p, session, a, action) = (
        root.to_owned(),
        p.to_string(),
        session.to_string(),
        a.clone(),
        action.to_string(),
    );
    let job_id = id.clone();
    let spawned=std::thread::Builder::new().name("lumo-deploy".into()).spawn(move||{
  let p=worker_p;
  let result=run(&root,&p,&session,&job_id,&server,&action,&a,&script,timeout,agent);
  if let Err(error)=result{if let Ok(db)=store::database(&root,&p){let detail=redact(&root,&p,&server,&error);let _=db.execute("UPDATE deployment_jobs SET status='failed',detail=?3,finished=?4 WHERE plugin=?1 AND id=?2 AND status IN ('queued','running','cancelling')",params![p,job_id,detail,now()]);}}
 });
    if spawned.is_err() {
        db.execute("UPDATE deployment_jobs SET status='failed',detail='无法启动部署线程',finished=?3 WHERE plugin=?1 AND id=?2",params![p,id,now()]).map_err(rowerr)?;
    }
    store::job(db, p, &id, None)
}
fn cancelled(db: &Connection, p: &str, id: &str) -> bool {
    db.query_row(
        "SELECT cancel FROM deployment_jobs WHERE plugin=?1 AND id=?2",
        params![p, id],
        |r| r.get::<_, i64>(0),
    )
    .unwrap_or(1)
        != 0
}
fn authorized(
    root: &Path,
    db: &Connection,
    p: &str,
    session: &str,
    server: &str,
    agent: bool,
) -> bool {
    let Ok(data) = crate::plugin_tools::snapshot(root) else {
        return false;
    };
    let enabled = data["plugins"].as_array().is_some_and(|ps| {
        ps.iter().any(|v| {
            v["id"] == p
                && v["enabled"] == true
                && v["manifest"]["permissions"]
                    .as_array()
                    .is_some_and(|ps| ps.contains(&json!("deploy.manage")))
        })
    });
    enabled
        && (!agent
            || (store::valid_session(root, session).is_ok()
                && store::context(db, p, session).ok().is_some_and(|ctx| {
                    ctx["servers"]
                        .as_array()
                        .is_some_and(|ss| ss.iter().any(|s| s["id"] == server))
                })))
}
fn redact(root: &Path, p: &str, server: &Value, output: &str) -> String {
    let mut s = output.to_string();
    if let Ok(Some(raw)) = crate::credentials::read(
        root,
        &store::credential_id(p, server["id"].as_str().unwrap_or("")),
    ) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            for key in ["password", "privateKey", "passphrase"] {
                if let Some(secret) = v[key].as_str().filter(|s| !s.is_empty()) {
                    s = s.replace(secret, "[已隐藏凭据]");
                }
            }
        }
    }
    s
}
fn finish(
    db: &Connection,
    p: &str,
    id: &str,
    status: &str,
    detail: &str,
    exit: Option<i32>,
) -> Result<(), String> {
    db.execute("UPDATE deployment_jobs SET status=?3,detail=?4,exit_code=?5,finished=?6 WHERE plugin=?1 AND id=?2",params![p,id,status,detail,exit,now()]).map_err(rowerr)?;
    Ok(())
}
fn save_output(
    root: &Path,
    db: &Connection,
    p: &str,
    id: &str,
    server: &Value,
    bytes: &[u8],
    truncated: bool,
) -> Result<(), String> {
    let mut output = redact(root, p, server, &String::from_utf8_lossy(bytes));
    if truncated {
        output.push_str("\n[输出已达到 512 KiB 上限；后续输出仍被读取，避免阻塞远端进程]");
    }
    db.execute(
        "UPDATE deployment_jobs SET output=?3 WHERE plugin=?1 AND id=?2",
        params![p, id, output],
    )
    .map_err(rowerr)?;
    Ok(())
}
fn run(
    root: &Path,
    p: &str,
    session: &str,
    id: &str,
    server: &Value,
    action: &str,
    a: &Value,
    script: &str,
    timeout: u64,
    agent: bool,
) -> Result<(), String> {
    let db = store::database(root, p)?;
    let sid = server["id"].as_str().unwrap_or("");
    if cancelled(&db, p, id) {
        return finish(&db, p, id, "cancelled", "已取消，未启动远端操作", None);
    }
    if !authorized(root, &db, p, session, sid, agent) {
        return Err("部署权限或环境授权已撤销".into());
    }
    db.execute("UPDATE deployment_jobs SET status='running',detail='正在建立 SSH 连接' WHERE plugin=?1 AND id=?2",params![p,id]).map_err(rowerr)?;
    let ssh = transport::connect(root, p, server)?;
    if cancelled(&db, p, id) {
        return finish(&db, p, id, "cancelled", "已取消，未启动远端操作", None);
    }
    if !authorized(root, &db, p, session, sid, agent) {
        return Err("部署权限或环境授权已撤销".into());
    }
    if action == "transfer" {
        let result = transfer(root, &db, p, session, id, server, &ssh, a, agent, timeout);
        return match result {
            Ok(path) => {
                save_output(root, &db, p, id, server, path.as_bytes(), false)?;
                finish(&db, p, id, "succeeded", "文件传输完成", Some(0))
            }
            Err(e) if cancelled(&db, p, id) => finish(&db, p, id, "cancelled", &e, None),
            Err(e) => Err(e),
        };
    }
    let mut channel = ssh.channel_session().map_err(rowerr)?;
    channel
        .exec(&transport::command(server, script, id))
        .map_err(rowerr)?;
    ssh.set_blocking(false);
    let started = Instant::now();
    let mut flushed = Instant::now();
    let mut checked = Instant::now();
    let mut bytes = Vec::new();
    let mut truncated = false;
    let mut invalid = false;
    db.execute(
        "UPDATE deployment_jobs SET detail='正在执行远端命令' WHERE plugin=?1 AND id=?2",
        params![p, id],
    )
    .map_err(rowerr)?;
    loop {
        if checked.elapsed() > Duration::from_secs(1) {
            invalid = !authorized(root, &db, p, session, sid, agent);
            checked = Instant::now();
        }
        let cancel = cancelled(&db, p, id);
        let timedout = started.elapsed() > Duration::from_secs(timeout);
        if cancel || timedout || invalid {
            let stopped = transport::stop(&ssh, server, id);
            let _ = channel.close();
            save_output(root, &db, p, id, server, &bytes, truncated)?;
            let detail = format!(
                "{}；{}",
                if invalid {
                    "授权已撤销"
                } else if timedout {
                    "执行超时"
                } else {
                    "已请求取消"
                },
                if stopped {
                    "已向远端进程发送终止信号，请检查服务状态"
                } else {
                    "未确认远端停止，需重新连接核对远端进程"
                }
            );
            return finish(
                &db,
                p,
                id,
                if timedout {
                    "timed_out"
                } else if invalid {
                    "failed"
                } else {
                    "cancelled"
                },
                &detail,
                None,
            );
        }
        let mut progress = false;
        for stream in [0, 1] {
            let mut buffer = [0u8; 8192];
            let result = if stream == 0 {
                channel.read(&mut buffer)
            } else {
                channel.stderr().read(&mut buffer)
            };
            match result {
                Ok(n) if n > 0 => {
                    progress = true;
                    let keep = n.min(OUTPUT_LIMIT.saturating_sub(bytes.len()));
                    bytes.extend_from_slice(&buffer[..keep]);
                    truncated |= keep < n;
                }
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(e) => return Err(format!("SSH 输出读取中断，远端状态待核对：{e}")),
            }
        }
        if flushed.elapsed() > Duration::from_millis(250) {
            save_output(root, &db, p, id, server, &bytes, truncated)?;
            flushed = Instant::now();
        }
        if channel.eof() && !progress {
            break;
        }
        if !progress {
            std::thread::sleep(Duration::from_millis(30));
        }
    }
    ssh.set_blocking(true);
    ssh.set_timeout(5000);
    channel.wait_close().map_err(rowerr)?;
    let exit = channel.exit_status().map_err(rowerr)?;
    save_output(root, &db, p, id, server, &bytes, truncated)?;
    finish(
        &db,
        p,
        id,
        if exit == 0 { "succeeded" } else { "failed" },
        if exit == 0 {
            "远端命令执行完成"
        } else {
            "远端命令返回非零退出码，请查看输出"
        },
        Some(exit),
    )
}
fn validate_transfer(a: &Value) -> Result<(), String> {
    let direction = text(a, "direction", 16)?;
    if !["upload", "download"].contains(&direction) {
        return Err("传输方向无效".into());
    }
    let path = text(a, "remotePath", 2000)?;
    if !path.starts_with('/')
        && !(path.len() > 3 && path.as_bytes()[1] == b':' && path.as_bytes()[2] == b'/')
    {
        return Err("远端路径必须为绝对路径".into());
    }
    if direction == "upload" {
        text(a, "localPath", 2000)?;
    } else {
        let name = text(a, "filename", 240)?;
        if name == "." || name == ".." || name.contains(['/', '\\']) {
            return Err("下载文件名不能含路径".into());
        }
    }
    Ok(())
}
fn transfer(
    root: &Path,
    db: &Connection,
    p: &str,
    session: &str,
    id: &str,
    server: &Value,
    ssh: &ssh2::Session,
    a: &Value,
    agent: bool,
    timeout: u64,
) -> Result<String, String> {
    let saved = store::valid_session(root, session)?;
    let data = crate::plugin_tools::snapshot(root)?;
    let cwd = data["workspaces"]
        .as_array()
        .and_then(|ws| ws.iter().find(|w| w["id"] == saved["workspaceId"]))
        .and_then(|w| w["path"].as_str())
        .or(saved["directory"].as_str())
        .ok_or("会话工作目录不存在")?;
    let upload = a["direction"] == "upload";
    let remote = text(a, "remotePath", 2000)?;
    let sftp = ssh.sftp().map_err(rowerr)?;
    let started = Instant::now();
    let local = if upload {
        crate::storage::within(cwd, text(a, "localPath", 2000)?)?
    } else {
        crate::data_paths::run_artifacts(Path::new(cwd), session, id)?
            .join(text(a, "filename", 240)?)
    };
    let temporary = if upload {
        format!("{remote}.lumo-{id}.part")
    } else {
        local
            .with_extension(format!("lumo-{id}.part"))
            .to_string_lossy()
            .to_string()
    };
    let transfer = (|| {
        let (mut input, mut output): (Box<dyn Read>, Box<dyn Write>) = if upload {
            let file = std::fs::File::open(&local).map_err(rowerr)?;
            if file.metadata().map_err(rowerr)?.len() > FILE_LIMIT {
                return Err("文件超过 128 MiB，请使用分片或仓库部署".into());
            }
            let file_remote = sftp.create(Path::new(&temporary)).map_err(rowerr)?;
            (Box::new(file), Box::new(file_remote))
        } else {
            if local.exists() {
                return Err("下载目标已存在，请使用其他文件名".into());
            }
            let file_remote = sftp.open(Path::new(remote)).map_err(rowerr)?;
            let file = std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&temporary)
                .map_err(rowerr)?;
            (Box::new(file_remote), Box::new(file))
        };
        let mut bytes = 0u64;
        let mut buffer = [0u8; 32768];
        loop {
            if cancelled(db, p, id) {
                return Err("传输已取消，临时文件会清理".into());
            }
            if started.elapsed() > Duration::from_secs(timeout) {
                return Err("文件传输超时".into());
            }
            if !authorized(
                root,
                db,
                p,
                session,
                server["id"].as_str().unwrap_or(""),
                agent,
            ) {
                return Err("部署授权已撤销".into());
            }
            let n = input.read(&mut buffer).map_err(rowerr)?;
            if n == 0 {
                break;
            }
            bytes += n as u64;
            if bytes > FILE_LIMIT {
                return Err("文件超过 128 MiB".into());
            }
            output.write_all(&buffer[..n]).map_err(rowerr)?;
        }
        output.flush().map_err(rowerr)?;
        drop(output);
        drop(input);
        if upload {
            sftp.rename(
                Path::new(&temporary),
                Path::new(remote),
                Some(ssh2::RenameFlags::OVERWRITE | ssh2::RenameFlags::ATOMIC),
            )
            .map_err(rowerr)?;
            Ok(format!("已上传 {bytes} 字节至 {remote}"))
        } else {
            std::fs::rename(&temporary, &local).map_err(rowerr)?;
            Ok(format!(
                "已下载 {bytes} 字节\n[{}](<{}>)",
                text(a, "filename", 240)?,
                local.display()
            ))
        }
    })();
    if transfer.is_err() {
        if upload {
            let _ = sftp.unlink(Path::new(&temporary));
        } else {
            let _ = std::fs::remove_file(&temporary);
        }
    }
    transfer
}
