pub fn metadata(content: &str) -> Result<(Option<String>, Option<String>), String> {
    let text = content.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    if !text.starts_with("---\n") {
        return Ok((None, None));
    }
    let end = text[4..]
        .find("\n---")
        .ok_or("SKILL.md 的 YAML 头信息未结束")?
        + 4;
    let value: serde_yaml::Value =
        serde_yaml::from_str(&text[4..end]).map_err(|e| format!("Skill 头信息无效：{e}"))?;
    Ok((
        value["name"].as_str().map(str::to_owned),
        value["description"].as_str().map(str::to_owned),
    ))
}
