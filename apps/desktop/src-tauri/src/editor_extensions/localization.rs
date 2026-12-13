use super::*;
use std::io::Read;
use std::sync::LazyLock;

static CHINESE: LazyLock<String> = LazyLock::new(|| {
    let mut text = String::new();
    flate2::read::GzDecoder::new(
        include_bytes!("../../resources/editor-locale/zh-cn.json.gz").as_slice(),
    )
    .read_to_string(&mut text)
    .expect("bundled official Chinese translation");
    text
});

pub(super) fn configure(base: &Path, profile: &Path) -> Result<(), String> {
    let folder = base.join("extensions/lumo.chinese-language-pack-1.148.0");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let translation = folder.join("main.i18n.json");
    runtime::write_if_changed(translation.clone(), &CHINESE)?;
    runtime::write_if_changed(
        folder.join("LICENSE.md"),
        include_str!("../../resources/editor-locale/LICENSE.md"),
    )?;
    runtime::write_if_changed(folder.join("package.json"),&serde_json::to_string(&json!({
        "name":"chinese-language-pack","publisher":"lumo","displayName":"Lumo 简体中文语言包",
        "version":"1.148.0","license":"MIT","engines":{"vscode":"^1.148.0"},
        "contributes":{"localizations":[{"languageId":"zh-cn","languageName":"Chinese Simplified","localizedLanguageName":"中文（简体）","translations":[{"id":"vscode","path":"./main.i18n.json"}]}]}
    })).map_err(|e|e.to_string())?)?;
    let file = profile.join("languagepacks.json");
    let mut packs = std::fs::read(&file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    // Code OSS generates its version-specific NLS cache using this standard language-pack index.
    if !packs["zh-cn"]["translations"]["vscode"]
        .as_str()
        .is_some_and(|path| Path::new(path).is_file())
        || packs["zh-cn"]["extensions"][0]["extensionIdentifier"]["id"]
            .as_str()
            .is_none()
    {
        packs["zh-cn"] = json!({"hash":"lumo-ms-ceintl-1.148.0","label":"中文（简体）","extensions":[{"extensionIdentifier":{"id":"lumo.chinese-language-pack"},"version":"1.148.0"}],"translations":{"vscode":translation}});
        runtime::write_if_changed(
            file,
            &serde_json::to_string(&packs).map_err(|e| e.to_string())?,
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_locale_works_offline_and_preserves_other_language_packs() {
        let root = std::env::temp_dir().join(format!("lumo-locale-{}", uuid::Uuid::new_v4()));
        let profile = root.join("profile");
        std::fs::create_dir_all(&profile).unwrap();
        std::fs::write(
            profile.join("languagepacks.json"),
            r#"{"ja":{"hash":"existing"}}"#,
        )
        .unwrap();
        configure(&root, &profile).unwrap();
        let packs: Value =
            serde_json::from_slice(&std::fs::read(profile.join("languagepacks.json")).unwrap())
                .unwrap();
        assert_eq!(packs["ja"]["hash"], "existing");
        assert_eq!(
            packs["zh-cn"]["extensions"][0]["extensionIdentifier"]["id"],
            "lumo.chinese-language-pack"
        );
        let text =
            std::fs::read_to_string(packs["zh-cn"]["translations"]["vscode"].as_str().unwrap())
                .unwrap();
        assert!(text.contains("转到定义"));
        configure(&root, &profile).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
}
