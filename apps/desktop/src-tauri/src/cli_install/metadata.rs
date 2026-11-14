//! Bounded official installer metadata transport, shared by every recipe.
use futures_util::StreamExt;
use std::{
    collections::BTreeMap,
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

const CACHE_ENTRIES: usize = 32;
const CACHE_BYTES: usize = 256 * 1024;
const CACHE_TTL: u64 = 60;
struct Entry {
    bytes: Vec<u8>,
    until: Instant,
}
struct Slot {
    entry: Arc<Mutex<Option<Entry>>>,
    touched: Instant,
}
struct Metadata {
    client: reqwest::Client,
    slots: Mutex<BTreeMap<String, Slot>>,
}
impl Metadata {
    fn new() -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .user_agent(concat!("Lumo/", env!("CARGO_PKG_VERSION")))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() > 5 {
                    attempt.error("安装源重定向过多")
                } else if attempt.url().scheme() != "https" {
                    attempt.error("安装源不能降级为 HTTP")
                } else {
                    attempt.follow()
                }
            }))
            .timeout(Duration::from_secs(45))
            .pool_max_idle_per_host(2)
            .pool_idle_timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            client,
            slots: Mutex::new(BTreeMap::new()),
        })
    }
    async fn slot(&self, key: &str) -> Arc<Mutex<Option<Entry>>> {
        let mut slots = self.slots.lock().await;
        if let Some(slot) = slots.get_mut(key) {
            slot.touched = Instant::now();
            return slot.entry.clone();
        }
        if slots.len() >= CACHE_ENTRIES {
            let evict = slots
                .iter()
                .filter(|(_, slot)| Arc::strong_count(&slot.entry) == 1)
                .min_by_key(|(_, slot)| slot.touched)
                .map(|(key, _)| key.clone());
            if let Some(key) = evict {
                slots.remove(&key);
            }
        }
        let entry = Arc::new(Mutex::new(None));
        // Don't evict an in-flight read or grow the retained cache without bound.
        if slots.len() < CACHE_ENTRIES {
            slots.insert(
                key.into(),
                Slot {
                    entry: entry.clone(),
                    touched: Instant::now(),
                },
            );
        }
        entry
    }
    async fn read(&self, url: reqwest::Url, limit: usize) -> Result<Vec<u8>, String> {
        let slot = self.slot(url.as_str()).await;
        let mut entry = slot.lock().await;
        if let Some(cached) = entry.as_ref().filter(|v| v.until > Instant::now()) {
            return if cached.bytes.len() <= limit {
                Ok(cached.bytes.clone())
            } else {
                Err("安装元数据超过大小限制".into())
            };
        }
        *entry = None; // Expired data is never a fallback for failed fresh reads.
        let (data, until) = download(&self.client, &url, limit).await?;
        if let Some(until) = until.filter(|_| data.len() <= CACHE_BYTES) {
            *entry = Some(Entry {
                bytes: data.clone(),
                until,
            });
        }
        Ok(data)
    }
}

fn cache_lifetime(headers: &reqwest::header::HeaderMap) -> Option<Duration> {
    let mut max_age = None;
    for line in headers.get_all(reqwest::header::CACHE_CONTROL) {
        for directive in line.to_str().ok()?.split(',').map(str::trim) {
            let (name, value) = directive
                .split_once('=')
                .map_or((directive, None), |(n, v)| (n.trim(), Some(v.trim())));
            if ["no-store", "no-cache", "private"]
                .iter()
                .any(|v| name.eq_ignore_ascii_case(v))
            {
                return None;
            }
            if name.eq_ignore_ascii_case("max-age") {
                if max_age.is_some() {
                    return None;
                }
                max_age = Some(value?.trim_matches('"').parse::<u64>().ok()?);
            }
        }
    }
    let age = headers
        .get(reqwest::header::AGE)
        .map(|v| v.to_str().ok()?.parse::<u64>().ok())
        .unwrap_or(Some(0))?;
    // Honor the response's existing age before applying our own stricter cap.
    let seconds = max_age?.saturating_sub(age).min(CACHE_TTL);
    if seconds == 0
        || headers.contains_key(reqwest::header::SET_COOKIE)
        || headers.get_all(reqwest::header::VARY).iter().any(|v| {
            v.to_str()
                .is_ok_and(|v| v.split(',').any(|s| s.trim() == "*"))
        })
    {
        None
    } else {
        Some(Duration::from_secs(seconds))
    }
}

pub(super) async fn bytes(url: &str, limit: usize) -> Result<Vec<u8>, String> {
    let url = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("安装源必须使用 HTTPS".into());
    }
    static SERVICE: OnceLock<Result<Metadata, String>> = OnceLock::new();
    SERVICE
        .get_or_init(Metadata::new)
        .as_ref()
        .map_err(Clone::clone)?
        .read(url, limit)
        .await
}
async fn download(
    client: &reqwest::Client,
    url: &reqwest::Url,
    limit: usize,
) -> Result<(Vec<u8>, Option<Instant>), String> {
    let mut attempt = 0;
    let response = loop {
        match client.get(url.clone()).send().await {
            Ok(response)
                if attempt == 0
                    && (response.status().is_server_error()
                        || response.status() == reqwest::StatusCode::REQUEST_TIMEOUT) =>
            {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            Ok(response) => break response,
            Err(error) if attempt == 0 && (error.is_connect() || error.is_timeout()) => {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            Err(error) => return Err(format!("无法读取官方安装源：{error}")),
        }
    };
    if !response.status().is_success() {
        return Err(metadata_error(&url, response.status(), response.headers()));
    }
    let until = cache_lifetime(response.headers()).map(|ttl| Instant::now() + ttl);
    let mut stream = response.bytes_stream();
    let mut data = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        if data.len() + chunk.len() > limit {
            return Err("安装元数据超过大小限制".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok((data, until))
}
fn metadata_error(
    url: &reqwest::Url,
    status: reqwest::StatusCode,
    headers: &reqwest::header::HeaderMap,
) -> String {
    // Never include query parameters, credentials or a remote response body in
    // an installation error. Identify the failing public resource and retain
    // numeric retry hints so transient limits can be distinguished from denial.
    let resource = format!("{}{}", url.host_str().unwrap_or("未知来源"), url.path());
    let exhausted = headers
        .get("x-ratelimit-remaining")
        .and_then(|v| v.to_str().ok())
        == Some("0");
    let hint = if status == reqwest::StatusCode::TOO_MANY_REQUESTS
        || (status == reqwest::StatusCode::FORBIDDEN && exhausted)
    {
        let seconds = headers
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<u64>().ok())
            .or_else(|| {
                headers
                    .get("x-ratelimit-reset")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<u64>().ok())
                    .map(|reset| {
                        reset.saturating_sub(
                            std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .unwrap_or_default()
                                .as_secs(),
                        )
                    })
            });
        match seconds.filter(|s| (1..=86400).contains(s)) {
            Some(s) => format!("请求频率受限，请约 {s} 秒后重试"),
            None => "请求频率受限，请稍后重试".into(),
        }
    } else if status == reqwest::StatusCode::FORBIDDEN {
        "访问被拒绝，请检查网络访问限制或稍后重试".into()
    } else if status == reqwest::StatusCode::NOT_FOUND {
        "官方资源暂不可用，请刷新安装计划后重试".into()
    } else {
        "请稍后刷新安装计划重试".into()
    };
    format!("官方安装源 {resource} 返回 {status}；{hint}。")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn freshness_honors_server_age_and_noncacheable_responses() {
        use reqwest::header::{HeaderMap, HeaderValue};
        let mut headers = HeaderMap::new();
        headers.insert(
            "cache-control",
            HeaderValue::from_static("public, max-age=120"),
        );
        headers.insert("age", HeaderValue::from_static("110"));
        assert_eq!(cache_lifetime(&headers), Some(Duration::from_secs(10)));
        headers.insert("age", HeaderValue::from_static("0"));
        assert_eq!(
            cache_lifetime(&headers),
            Some(Duration::from_secs(CACHE_TTL))
        );
        for directive in [
            "max-age=0",
            "max-age=60, no-store",
            "max-age=60, no-cache",
            "private, max-age=60",
            "max-age=bad",
            "max-age=1, max-age=2",
            "public",
        ] {
            headers.insert("cache-control", directive.parse().unwrap());
            assert_eq!(cache_lifetime(&headers), None, "{directive}");
        }
        headers.insert("cache-control", HeaderValue::from_static("max-age=60"));
        headers.insert("age", HeaderValue::from_static("61"));
        assert_eq!(cache_lifetime(&headers), None);
        headers.insert("age", HeaderValue::from_static("invalid"));
        assert_eq!(cache_lifetime(&headers), None);
        headers.remove("age");
        headers.insert("vary", HeaderValue::from_static("*"));
        assert_eq!(cache_lifetime(&headers), None);
        headers.remove("vary");
        headers.insert("set-cookie", HeaderValue::from_static("session=secret"));
        assert_eq!(cache_lifetime(&headers), None);
    }
    #[tokio::test]
    async fn concurrent_reads_share_fresh_response_but_expiry_failure_never_reuses_old_data() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = reqwest::Url::parse(&format!(
            "http://{}/metadata",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        let requests = count.clone();
        let server = tokio::spawn(async move {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = [0; 8192];
                socket.read(&mut buf).await.unwrap();
                let n = requests.fetch_add(1, Ordering::SeqCst);
                let (status, body) = match n {
                    0 => ("200 OK", "original"),
                    1 => ("403 Forbidden", "denied"),
                    _ => ("200 OK", "fresh"),
                };
                let response = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nCache-Control: public, max-age=60\r\nConnection: close\r\n\r\n{body}", body.len());
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let mut service = Metadata::new().unwrap();
        // A system proxy may be configured on the test machine. This fixture
        // is loopback-only; the production client keeps the user's proxy.
        service.client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        let results =
            futures_util::future::join_all((0..12).map(|_| service.read(url.clone(), 1024))).await;
        assert!(
            results
                .iter()
                .all(|v| v.as_deref() == Ok(b"original".as_slice())),
            "{results:?}"
        );
        assert_eq!(count.load(Ordering::SeqCst), 1);
        assert!(service
            .read(url.clone(), 2)
            .await
            .unwrap_err()
            .contains("大小限制"));
        assert_eq!(
            count.load(Ordering::SeqCst),
            1,
            "a smaller consumer limit still applies to cached data"
        );
        service
            .slot(url.as_str())
            .await
            .lock()
            .await
            .as_mut()
            .unwrap()
            .until = Instant::now() - Duration::from_secs(1);
        assert!(service
            .read(url.clone(), 1024)
            .await
            .unwrap_err()
            .contains("403 Forbidden"));
        assert_eq!(count.load(Ordering::SeqCst), 2);
        assert_eq!(service.read(url, 1024).await.unwrap(), b"fresh");
        assert_eq!(
            count.load(Ordering::SeqCst),
            3,
            "failures cannot turn an expired entry into a successful cached plan"
        );
        server.abort();
    }
    #[tokio::test]
    async fn retained_cache_is_bounded_while_reads_are_in_flight() {
        let service = Metadata::new().unwrap();
        let mut active = Vec::new();
        for n in 0..100 {
            active.push(service.slot(&format!("https://official.test/{n}")).await);
        }
        assert_eq!(service.slots.lock().await.len(), CACHE_ENTRIES);
        drop(active);
        let _ = service.slot("https://official.test/latest").await;
        assert_eq!(service.slots.lock().await.len(), CACHE_ENTRIES);
    }
    #[tokio::test]
    async fn rate_limits_do_not_retry_immediately_and_large_metadata_does_not_fill_cache() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let count = Arc::new(AtomicUsize::new(0));
        let requests = count.clone();
        let server = tokio::spawn(async move {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = [0; 8192];
                socket.read(&mut buf).await.unwrap();
                let first = requests.fetch_add(1, Ordering::SeqCst) == 0;
                let status = if first {
                    "429 Too Many Requests"
                } else {
                    "200 OK"
                };
                let body = if first {
                    Vec::new()
                } else {
                    vec![b'a'; CACHE_BYTES + 1]
                };
                socket.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nCache-Control: public, max-age=60\r\nRetry-After: 90\r\nConnection: close\r\n\r\n", body.len()).as_bytes()).await.unwrap();
                socket.write_all(&body).await.unwrap();
            }
        });
        let mut service = Metadata::new().unwrap();
        service.client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        let denied = service
            .read(
                reqwest::Url::parse(&format!("{base}/limited")).unwrap(),
                1024,
            )
            .await
            .unwrap_err();
        assert!(denied.contains("90 秒后重试"));
        assert_eq!(count.load(Ordering::SeqCst), 1);
        let url = reqwest::Url::parse(&format!("{base}/large")).unwrap();
        for _ in 0..2 {
            assert_eq!(
                service
                    .read(url.clone(), CACHE_BYTES + 10)
                    .await
                    .unwrap()
                    .len(),
                CACHE_BYTES + 1
            );
        }
        assert_eq!(count.load(Ordering::SeqCst), 3);
        assert!(service.slot(url.as_str()).await.lock().await.is_none());
        server.abort();
    }
    #[test]
    fn metadata_failures_identify_resource_and_rate_limit_without_leaking_query() {
        use reqwest::{header::HeaderMap, StatusCode};
        let url = reqwest::Url::parse(
            "https://api.github.com/repos/vendor/tool/releases/latest?token=private",
        )
        .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-ratelimit-remaining", "0".parse().unwrap());
        headers.insert("retry-after", "90".parse().unwrap());
        let message = metadata_error(&url, StatusCode::FORBIDDEN, &headers);
        assert!(message.contains("api.github.com/repos/vendor/tool/releases/latest"));
        assert!(message.contains("90 秒后重试"));
        assert!(!message.contains("private"));
        assert!(!message.contains("token"));
        headers.insert("retry-after", "18446744073709551615".parse().unwrap());
        let message = metadata_error(&url, StatusCode::TOO_MANY_REQUESTS, &headers);
        assert!(message.contains("请稍后重试"));
        assert!(!message.contains("18446744073709551615"));
        let message = metadata_error(&url, StatusCode::FORBIDDEN, &HeaderMap::new());
        assert!(message.contains("访问被拒绝"));
        assert!(!message.contains("请求频率受限"));
        assert!(
            metadata_error(&url, StatusCode::NOT_FOUND, &HeaderMap::new()).contains("刷新安装计划")
        );
    }
}
