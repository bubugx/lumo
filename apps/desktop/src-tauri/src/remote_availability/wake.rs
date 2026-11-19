use serde_json::{json, Value};
use std::net::Ipv4Addr;
pub fn packet(mac: &str) -> Result<[u8; 102], String> {
    let parts: Vec<_> = mac.split([':', '-']).collect();
    if parts.len() != 6 || parts.iter().any(|p| p.len() != 2) {
        return Err("请填写 6 组十六进制网卡地址，例如 00:11:22:33:44:55".into());
    }
    let mut address = [0; 6];
    for (i, p) in parts.iter().enumerate() {
        address[i] = u8::from_str_radix(p, 16).map_err(|_| "网卡地址无效")?;
    }
    if address == [0; 6] || address[0] & 1 != 0 {
        return Err("请填写目标电脑的单播网卡地址".into());
    }
    let mut bytes = [255; 102];
    for chunk in bytes[6..].chunks_mut(6) {
        chunk.copy_from_slice(&address);
    }
    Ok(bytes)
}
pub fn destination(raw: &str) -> Result<Ipv4Addr, String> {
    let ip: Ipv4Addr = raw.parse().map_err(|_| "请填写局域网 IPv4 广播地址")?;
    if ip != Ipv4Addr::BROADCAST && !ip.is_private() {
        return Err("唤醒包仅允许发往本地私有网络".into());
    }
    Ok(ip)
}
pub async fn send(mac: &str, broadcast: &str) -> Result<Value, String> {
    let bytes = packet(mac)?;
    let address = destination(broadcast)?;
    let socket = tokio::net::UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| e.to_string())?;
    socket.set_broadcast(true).map_err(|e| e.to_string())?;
    for _ in 0..3 {
        socket
            .send_to(&bytes, (address, 9))
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(json!({"sent":true,"packets":3,"awake":false,"sentAt":crate::host_store::now()}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn magic_packet_and_local_destinations() {
        let p = packet("00:11:22:33:44:55").unwrap();
        assert_eq!(&p[..6], &[255; 6]);
        for c in p[6..].chunks(6) {
            assert_eq!(c, &[0, 17, 34, 51, 68, 85]);
        }
        assert!(packet("ff:ff:ff:ff:ff:ff").is_err());
        assert!(packet("00:11:22:33:44").is_err());
        assert!(destination("8.8.8.8").is_err());
        assert!(destination("127.0.0.1").is_err());
        assert!(destination("192.168.1.255").is_ok());
    }
}
