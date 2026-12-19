use super::*;
use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use ssh2::Session;
use std::{
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs},
    time::Duration,
};
pub fn handshake(a: &Value) -> Result<Session, String> {
    let host = text(a, "host", 253)?;
    if host
        .chars()
        .any(|c| c.is_whitespace() || "/@\\".contains(c))
    {
        return Err("主机名无效".into());
    }
    let port = a["port"]
        .as_u64()
        .filter(|p| *p > 0 && *p <= 65535)
        .ok_or("SSH 端口无效")? as u16;
    let addresses = (host, port)
        .to_socket_addrs()
        .map_err(|_| "无法解析服务器地址")?;
    let mut tcp = None;
    for address in addresses.take(8) {
        if let Ok(s) = TcpStream::connect_timeout(&address, Duration::from_secs(8)) {
            tcp = Some(s);
            break;
        }
    }
    let stream = tcp.ok_or("无法连接 SSH，请检查地址、端口和防火墙")?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    let mut session = Session::new().map_err(|e| e.to_string())?;
    session.set_tcp_stream(stream);
    session.set_timeout(10000);
    session
        .handshake()
        .map_err(|e| format!("SSH 握手失败：{e}"))?;
    Ok(session)
}
fn host_fingerprint(s: &Session) -> Result<String, String> {
    let (key, _) = s.host_key().ok_or("SSH 未提供主机密钥")?;
    Ok(format!(
        "SHA256:{}",
        STANDARD_NO_PAD.encode(Sha256::digest(key))
    ))
}
pub fn fingerprint(a: &Value) -> Result<Value, String> {
    let s = handshake(a)?;
    Ok(json!({"fingerprint":host_fingerprint(&s)?}))
}
pub fn connect(root: &Path, p: &str, server: &Value) -> Result<Session, String> {
    let s = handshake(server)?;
    if host_fingerprint(&s)? != server["fingerprint"].as_str().unwrap_or("") {
        return Err("SSH 主机指纹已改变，已拒绝发送凭据；请核对服务器后重新保存连接".into());
    }
    let raw = crate::credentials::read(
        root,
        &store::credential_id(p, server["id"].as_str().unwrap_or("")),
    )?
    .unwrap_or("{}".into());
    let secret: Value = serde_json::from_str(&raw).map_err(|_| "连接凭据无效")?;
    let user = text(server, "username", 100)?;
    let result = match server["auth"].as_str().unwrap_or("") {
        "password" => s.userauth_password(user, secret["password"].as_str().ok_or("缺少密码")?),
        "agent" => s.userauth_agent(user),
        "key" => {
            let folder = crate::data_paths::scratch(&uuid::Uuid::new_v4().to_string())?;
            let key = folder.path().join("identity");
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let result = (|| {
                options
                    .open(&key)
                    .map_err(|e| e.to_string())?
                    .write_all(secret["privateKey"].as_str().ok_or("缺少私钥")?.as_bytes())
                    .map_err(|e| e.to_string())?;
                s.userauth_pubkey_file(user, None, &key, secret["passphrase"].as_str())
                    .map_err(|_| "SSH 私钥认证失败".to_string())
            })();
            let _ = std::fs::remove_file(key);
            let _ = std::fs::remove_dir(folder.path());
            result?;
            return if s.authenticated() {
                Ok(s)
            } else {
                Err("SSH 认证失败".into())
            };
        }
        _ => return Err("认证方式无效".into()),
    };
    result.map_err(|_| "SSH 认证失败，请检查账号、密码或密钥")?;
    if !s.authenticated() {
        return Err("SSH 认证失败".into());
    }
    Ok(s)
}
pub fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
pub fn powershell(s: &str) -> String {
    use base64::engine::general_purpose::STANDARD;
    let bytes: Vec<u8> = s.encode_utf16().flat_map(u16::to_le_bytes).collect();
    format!(
        "powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand {}",
        STANDARD.encode(bytes)
    )
}
pub fn command(server: &Value, script: &str, job: &str) -> String {
    if server["os"] == "windows" {
        powershell(&format!("$ErrorActionPreference='Stop'; $marker=Join-Path $env:TEMP 'lumo-{job}.pid'; [IO.File]::WriteAllText($marker,[string]$PID); try {{ & {{ {script}\n }}; if($LASTEXITCODE -and $LASTEXITCODE -ne 0){{exit $LASTEXITCODE}} }} finally {{ Remove-Item -LiteralPath $marker -ErrorAction SilentlyContinue }}"))
    } else {
        // setsid creates a process group on Linux; POSIX fallback records the shell PID.
        let inner = format!(
            "umask 077; echo $$ > /tmp/lumo-{job}.pid; trap 'rm -f /tmp/lumo-{job}.pid' EXIT; {}",
            script
        );
        format!(
            "if command -v setsid >/dev/null 2>&1; then setsid sh -c {}; else sh -c {}; fi",
            quote(&inner),
            quote(&inner)
        )
    }
}
pub fn stop(s: &Session, server: &Value, job: &str) -> bool {
    s.set_blocking(true);
    s.set_timeout(3000);
    let command = if server["os"] == "windows" {
        powershell(&format!("$p=Join-Path $env:TEMP 'lumo-{job}.pid'; if(!(Test-Path $p)){{exit 3}}; $target=[int](Get-Content $p); taskkill.exe /PID $target /T /F; exit $LASTEXITCODE"))
    } else {
        format!("p=$(cat /tmp/lumo-{job}.pid 2>/dev/null) || exit 3; case $p in ''|*[!0-9]*) exit 3;; esac; kill -TERM -- -\"$p\" 2>/dev/null || {{ pkill -TERM -P \"$p\" 2>/dev/null; kill -TERM \"$p\"; }}")
    };
    let result = (|| {
        let mut c = s.channel_session().ok()?;
        c.exec(&command).ok()?;
        let mut discard = String::new();
        let _ = c.read_to_string(&mut discard);
        c.wait_close().ok()?;
        Some(c.exit_status().ok()? == 0)
    })();
    result.unwrap_or(false)
}
pub fn inspect_script(server: &Value) -> String {
    if server["os"] == "windows" {
        r#"$os=Get-CimInstance Win32_OperatingSystem; $cpu=Get-CimInstance Win32_Processor; [PSCustomObject]@{hostname=$env:COMPUTERNAME;system=$os.Caption;architecture=$os.OSArchitecture;cpu=($cpu|Measure-Object NumberOfLogicalProcessors -Sum).Sum;memoryTotalKB=$os.TotalVisibleMemorySize;memoryFreeKB=$os.FreePhysicalMemory;disks=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3'|Select-Object DeviceID,Size,FreeSpace);services=@(Get-Service|Select-Object -First 30 Name,Status)} | ConvertTo-Json -Depth 4"#.into()
    } else {
        r#"printf '\n=== SYSTEM ===\n'; hostname; uname -srm; if [ -r /etc/os-release ]; then cat /etc/os-release; fi; printf '\n=== CPU / LOAD ===\n'; getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu; uptime; printf '\n=== MEMORY ===\n'; if command -v free >/dev/null 2>&1; then free -m; else vm_stat 2>/dev/null || sysctl hw.physmem; fi; printf '\n=== DISK ===\n'; df -h; printf '\n=== RUNTIMES ===\n'; for c in docker nginx node python3 git systemctl; do command -v "$c" 2>/dev/null || true; done; printf '\n=== SERVICES ===\n'; if command -v systemctl >/dev/null 2>&1; then systemctl list-units --type=service --state=running --no-pager --no-legend | head -30; elif command -v launchctl >/dev/null 2>&1; then launchctl list | head -30; fi"#.into()
    }
}
pub fn service_script(server: &Value, a: &Value) -> Result<String, String> {
    let manager = text(a, "manager", 20)?;
    let operation = text(a, "operation", 20)?;
    if !["list", "status", "start", "stop", "restart", "logs"].contains(&operation) {
        return Err("服务操作无效".into());
    }
    let name = if operation == "list" {
        ""
    } else {
        text(a, "name", 160)?
    };
    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"._@:-".contains(&b))
    {
        return Err("服务名称无效".into());
    }
    match manager {
 "systemd"=>Ok(if operation=="list"{"systemctl list-units --type=service --all --no-pager".into()}else if operation=="logs"{format!("journalctl -u {} -n 120 --no-pager",quote(name))}else{format!("systemctl {operation} --no-pager -- {}",quote(name))}),
 "docker"=>Ok(if operation=="list"{"docker ps -a --format '{{json .}}'".into()}else{let op=if operation=="status"{"inspect"}else{operation};format!("docker {op} {} -- {}",if operation=="logs"{"--tail 120"}else{""},quote(name))}),
 "windows" if server["os"]=="windows"=>Ok(match operation {"list"=>"Get-Service | Select-Object Name,Status,DisplayName | ConvertTo-Json".into(),"status"=>format!("Get-Service -Name '{name}' | Format-List"),"logs"=>format!("Get-WinEvent -FilterHashtable @{{LogName='System';ProviderName='Service Control Manager'}} -MaxEvents 100 | Where-Object {{$_.Message -like '*{name}*'}} | Format-List TimeCreated,Message"),op=>format!("{}-Service -Name '{name}' -ErrorAction Stop",match op{"start"=>"Start","stop"=>"Stop",_=>"Restart"})}),
 "launchd" if server["os"]!="windows"=>Ok(match operation{"list"=>"launchctl list".into(),"status"=>format!("launchctl print {}",quote(&format!("system/{name}"))),"restart"|"start"=>format!("launchctl kickstart -k {}",quote(&format!("system/{name}"))),"stop"=>format!("launchctl kill SIGTERM {}",quote(&format!("system/{name}"))),_=>return Err("launchd 日志请使用执行命令查询 log show".into())}),
 _=>Err("服务管理器与服务器系统不匹配".into())
 }
}
