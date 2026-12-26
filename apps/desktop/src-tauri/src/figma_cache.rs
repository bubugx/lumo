//! Private, credential-scoped design snapshots and server-directed cooldowns.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    future::Future,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, Weak},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

const TTL: u64 = 3600;
#[derive(Debug, Clone)]
pub enum FetchError {
    Message(String),
    Limited {
        seconds: u64,
        plan: String,
        seat: String,
    },
}
impl From<String> for FetchError {
    fn from(value: String) -> Self {
        Self::Message(value)
    }
}
impl From<&str> for FetchError {
    fn from(value: &str) -> Self {
        Self::Message(value.into())
    }
}
impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Message(message) => f.write_str(message),
            Self::Limited {
                seconds,
                plan,
                seat,
            } => f.write_str(&limit_message(now() + seconds, plan, seat)),
        }
    }
}
const MAX_BYTES: u64 = 96 * 1024 * 1024;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn hash(value: &[u8]) -> String {
    format!("{:x}", Sha256::digest(value))
}
fn scope(root: &Path, token: &str) -> PathBuf {
    root.join("cache/figma").join(hash(token.as_bytes()))
}
async fn read(path: &Path) -> Value {
    if !tokio::fs::metadata(path)
        .await
        .is_ok_and(|m| m.len() <= 20 * 1024 * 1024)
    {
        return Value::Null;
    }
    tokio::fs::read(path)
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null)
}
async fn save(path: PathBuf, value: Value) {
    let _ = tokio::task::spawn_blocking(move || {
        crate::storage::save(&path, &value)?;
        let directory = path.parent().unwrap();
        let mut entries = std::fs::read_dir(directory)
            .map_err(|e| e.to_string())?
            .flatten()
            .filter(|e| e.file_name() != "cooldown.json")
            .filter_map(|e| {
                e.metadata()
                    .ok()
                    .filter(|m| m.is_file())
                    .map(|m| (e.path(), m.len(), m.modified().ok()))
            })
            .collect::<Vec<_>>();
        entries.sort_by_key(|e| e.2);
        let mut total = entries.iter().map(|e| e.1).sum::<u64>();
        let count = entries.len();
        for (i, (file, size, _)) in entries.into_iter().enumerate() {
            if total <= MAX_BYTES && count - i <= 64 {
                break;
            }
            if file != path && std::fs::remove_file(file).is_ok() {
                total = total.saturating_sub(size);
            }
        }
        Ok::<_, String>(())
    })
    .await;
}
fn lock(path: &Path) -> Arc<AsyncMutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Weak<AsyncMutex<()>>>>> = OnceLock::new();
    let mut locks = LOCKS.get_or_init(Default::default).lock().unwrap();
    locks.retain(|_, value| value.strong_count() > 0);
    if let Some(lock) = locks.get(path).and_then(Weak::upgrade) {
        return lock;
    }
    let lock = Arc::new(AsyncMutex::new(()));
    locks.insert(path.into(), Arc::downgrade(&lock));
    lock
}
fn limit_message(until: u64, plan: &str, seat: &str) -> String {
    let seconds = until.saturating_sub(now()).max(1);
    let wait = if seconds >= 86400 {
        format!("约 {} 天", seconds.div_ceil(86400))
    } else if seconds >= 3600 {
        format!("约 {} 小时", seconds.div_ceil(3600))
    } else {
        format!("约 {} 分钟", seconds.div_ceil(60))
    };
    let reason = if plan == "starter" && seat == "low" {
        "此设计稿属于免费套餐，当前席位的设计读取接口按月提供少量额度，少量预览也可能触及上限。"
    } else {
        "限额由设计稿所属套餐、当前席位和接口类型共同决定。"
    };
    format!("Figma API 配额已受限，服务端要求等待{wait}。{reason}应用已暂停重复请求；重新保存或更换同一账号的令牌无法增加额度。")
}
fn stale(cached: &Value, until: u64) -> Option<Value> {
    let mut data = cached.get("data")?.clone();
    let message = if until == 0 {
        "无法连接 Figma，正在显示本机缓存。连接恢复后可再次同步。"
    } else {
        "Figma 暂时受限，正在显示本机缓存；恢复后可点击同步更新。"
    };
    data.as_object_mut()?.insert(
        "_lumoCache".into(),
        json!({"stale":true,"cachedAt":cached["at"],"retryAt":until,"message":message}),
    );
    Some(data)
}
pub async fn get(
    root: &Path,
    token: &str,
    action: &str,
    args: &Value,
    fetch: impl Future<Output = Result<Value, FetchError>>,
) -> Result<Value, String> {
    let dir = scope(root, token);
    let mut identity = args.clone();
    if let Some(map) = identity.as_object_mut() {
        map.remove("force");
    }
    let path = dir.join(format!(
        "{}.json",
        hash(format!("{action}:{identity}").as_bytes())
    ));
    let guard = lock(&path);
    let _guard = guard.lock().await;
    let cached = read(&path).await;
    let ttl = if args["version"].as_str().is_some_and(|v| !v.is_empty()) {
        86400
    } else {
        TTL
    };
    if args["force"] != true
        && cached["at"]
            .as_u64()
            .is_some_and(|at| now().saturating_sub(at) < ttl)
    {
        if let Some(data) = cached.get("data") {
            return Ok(data.clone());
        }
    }
    // Limit outstanding API calls; after a 429, queued requests re-check the
    // persisted deadline rather than exhausting more of the same quota.
    static NETWORK: OnceLock<Semaphore> = OnceLock::new();
    let _permit = NETWORK
        .get_or_init(|| Semaphore::new(2))
        .acquire()
        .await
        .map_err(|_| "设计连接已关闭")?;
    let cooldown = read(&dir.join("cooldown.json")).await;
    let until = cooldown["until"].as_u64().unwrap_or(0);
    if until > now() {
        return stale(&cached, until).ok_or_else(|| {
            limit_message(
                until,
                cooldown["plan"].as_str().unwrap_or(""),
                cooldown["seat"].as_str().unwrap_or(""),
            )
        });
    }
    match fetch.await {
        Ok(data) => {
            save(path, json!({"at":now(),"data":data})).await;
            Ok(data)
        }
        Err(error) => {
            if let FetchError::Limited {
                seconds,
                ref plan,
                ref seat,
            } = error
            {
                let until = now() + seconds.clamp(1, 86400 * 30);
                // Independent requests can share this cooldown file.
                let cooldown_path = dir.join("cooldown.json");
                let lock = lock(&cooldown_path);
                let _guard = lock.lock().await;
                save(
                    cooldown_path,
                    json!({"until":until,"plan":plan,"seat":seat}),
                )
                .await;
                return stale(&cached, until).ok_or_else(|| limit_message(until, plan, seat));
            }
            // Authentication/permission failures never fall back to old data.
            let error = error.to_string();
            if error.starts_with("无法连接 Figma") {
                if let Some(data) = stale(&cached, 0) {
                    return Ok(data);
                }
            }
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cache_survives_reopen_deduplicates_and_respects_server_cooldown_and_credentials() {
        let root = std::env::temp_dir().join(format!("lumo-figma-cache-{}", uuid::Uuid::new_v4()));
        let args = json!({"fileKey":"fixture"});
        let value = json!({"name":"设计","document":{"id":"0:1"}});
        let one = get(&root, "test-token", "file", &args, async {
            Ok(value.clone())
        });
        let two = get(&root, "test-token", "file", &args, async {
            panic!("same request must be shared")
        });
        let (a, b) = tokio::join!(one, two);
        assert_eq!(a.unwrap(), value);
        assert_eq!(b.unwrap(), value);
        let force = json!({"fileKey":"fixture","force":true});
        let offline = get(&root, "test-token", "file", &force, async {
            Err("无法连接 Figma，请检查网络后重试".into())
        })
        .await
        .unwrap();
        assert_eq!(offline["document"], value["document"]);
        assert_eq!(offline["_lumoCache"]["retryAt"], 0);
        assert!(offline["_lumoCache"]["message"]
            .as_str()
            .unwrap()
            .starts_with("无法连接 Figma"));
        let cached = get(&root, "test-token", "file", &force, async {
            Err(FetchError::Limited {
                seconds: 393209,
                plan: "starter".into(),
                seat: "low".into(),
            })
        })
        .await
        .unwrap();
        assert_eq!(cached["document"], value["document"]);
        assert_eq!(cached["_lumoCache"]["stale"], true);
        let blocked = get(&root, "test-token", "nodes", &args, async {
            panic!("cooldown must prevent network even for a new request")
        })
        .await
        .unwrap_err();
        assert!(blocked.contains("约 5 天"));
        assert!(blocked.contains("按月"));
        let cached = get(&root, "test-token", "file", &force, async {
            panic!("force cannot bypass upstream cooldown")
        })
        .await
        .unwrap();
        assert_eq!(cached["_lumoCache"]["stale"], true);
        let changed = get(&root, "other-token", "file", &args, async {
            Err("Figma 访问被拒绝".into())
        })
        .await
        .unwrap_err();
        assert_eq!(changed, "Figma 访问被拒绝");
        std::fs::remove_dir_all(root).unwrap();
    }
}
