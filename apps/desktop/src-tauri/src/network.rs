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
