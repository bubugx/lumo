use base64::{engine::general_purpose::STANDARD, Engine};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use serde_json::{json, Value};
fn key(raw: &str) -> Result<aead::LessSafeKey, String> {
    let bytes = STANDARD.decode(raw).map_err(|_| "连接密钥无效")?;
    Ok(aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &bytes).map_err(|_| "连接密钥长度无效")?,
    ))
}
pub fn encrypt(secret: &str, room: &str, value: Value) -> Result<Value, String> {
    let mut nonce = [0; 12];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| "无法生成消息随机数")?;
    let mut bytes = serde_json::to_vec(&json!({"time":crate::host_store::now(),"value":value}))
        .map_err(|e| e.to_string())?;
    key(secret)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(room.as_bytes()),
            &mut bytes,
        )
        .map_err(|_| "无法加密远程消息")?;
    Ok(json!({"v":1,"nonce":STANDARD.encode(nonce),"data":STANDARD.encode(bytes)}))
}
#[cfg(test)]
fn decrypt(secret: &str, room: &str, packet: &Value) -> Result<Value, String> {
    decrypt_timed(secret, room, packet).map(|(value, _)| value)
}
pub fn decrypt_timed(secret: &str, room: &str, packet: &Value) -> Result<(Value, u64), String> {
    if packet["v"] != 1 {
        return Err("远程协议版本无效".into());
    }
    let data = packet["data"]
        .as_str()
        .filter(|s| s.len() <= 1_400_000)
        .ok_or("消息过大或格式错误")?;
    let mut bytes = STANDARD.decode(data).map_err(|_| "远程消息格式错误")?;
    let nonce = STANDARD
        .decode(packet["nonce"].as_str().ok_or("消息缺少随机数")?)
        .map_err(|_| "消息随机数无效")?;
    let nonce: [u8; 12] = nonce.try_into().map_err(|_| "消息随机数长度无效")?;
    let plain = key(secret)?
        .open_in_place(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(room.as_bytes()),
            &mut bytes,
        )
        .map_err(|_| "无法验证远程消息")?;
    let body: Value = serde_json::from_slice(plain).map_err(|_| "远程消息格式错误")?;
    let time = body["time"].as_u64().ok_or("消息缺少有效时间")?;
    if time.abs_diff(crate::host_store::now()) > 120_000 {
        return Err("消息已过期，请检查设备时间".into());
    }
    Ok((body["value"].clone(), time))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authenticated_room_and_tampering() {
        let secret = STANDARD.encode([7; 32]);
        let packet = encrypt(&secret, "room", json!({"text":"中文"})).unwrap();
        assert_eq!(decrypt(&secret, "room", &packet).unwrap()["text"], "中文");
        assert!(decrypt(&secret, "other", &packet).is_err());
        let mut altered = packet;
        altered["data"] = json!(STANDARD.encode([0; 64]));
        assert!(decrypt(&secret, "room", &altered).is_err());
    }
}
