//! Local control traffic must stay on loopback even when the OS configures a proxy.
//! Public provider/service URLs retain the user's normal proxy configuration.
pub fn is_loopback(url: &reqwest::Url) -> bool {
    url.host_str().is_some_and(|host| {
        host.eq_ignore_ascii_case("localhost")
            || host
                .trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    })
}
pub fn builder(url: &reqwest::Url) -> reqwest::ClientBuilder {
    let builder = reqwest::Client::builder();
    if is_loopback(url) {
        builder.no_proxy()
    } else {
        builder
    }
}
pub fn client(url: &reqwest::Url) -> Result<reqwest::Client, String> {
    builder(url).build().map_err(|e| e.to_string())
}
/// reqwest's Display omits its source chain. Classify it without exposing
/// credentials embedded in a proxy URL or the destination's query string.
pub fn request_error(error: &reqwest::Error) -> String {
    let mut causes = String::new();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        causes.push_str(&cause.to_string().to_lowercase());
        source = cause.source();
    }
    if error.is_timeout() {
        "连接超时，请检查网络及系统代理设置后重试。".into()
    } else if causes.contains("certificate") || causes.contains("unknownissuer") {
        "HTTPS 证书验证失败，请检查系统时间和系统受信任证书；使用企业代理时请确认其证书已正确安装。".into()
    } else if causes.contains("dns") || causes.contains("resolve") || causes.contains("主机") {
        "域名解析失败，请检查 DNS、网络及系统代理设置。".into()
    } else if error.is_connect() {
        "网络连接失败，请检查网络、防火墙及系统代理设置后重试。".into()
    } else {
        "网络请求失败，请检查网络及系统代理设置后重试。".into()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bypasses_only_literal_loopback_destinations() {
        for url in [
            "http://localhost:1420",
            "http://127.0.0.1:3210",
            "http://127.2.3.4",
            "http://[::1]:1234",
        ] {
            assert!(is_loopback(&reqwest::Url::parse(url).unwrap()));
        }
        for url in [
            "https://localhost.example",
            "https://example.com",
            "https://192.168.1.2",
        ] {
            assert!(!is_loopback(&reqwest::Url::parse(url).unwrap()));
        }
    }
}
