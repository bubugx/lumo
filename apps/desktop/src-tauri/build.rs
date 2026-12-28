fn main() {
    println!("cargo:rerun-if-env-changed=VITE_LUMO_API");
    println!("cargo:rerun-if-env-changed=LUMO_UPDATE_SERVICE");
    #[cfg(feature = "desktop")]
    build_desktop();
}

#[cfg(feature = "desktop")]
fn build_desktop() {
    for source in [
        "browser-events",
        "browser-navigation",
        "browser-mirror",
        "browser-picker",
        "browser-tools",
        "computer_tools/macos",
        "editor_extensions/launcher",
        "editor_extensions/extension",
        "editor_extensions/sidebar",
        "editor_extensions/terminal-layout",
        "editor_extensions/dock-layout",
        "editor_extensions/hover-layout",
        "editor_extensions/edit-shortcut",
        "editor_extensions/visual-probe",
        "editor_extensions/inspect",
        "editor_extensions/webview-layout",
    ] {
        println!("cargo:rerun-if-changed=src/{source}.ts");
    }
    println!("cargo:rerun-if-changed=../scripts/build-native-scripts.mjs");
    let scripts_status = std::process::Command::new("node")
        .arg("../scripts/build-native-scripts.mjs")
        .arg(std::env::var_os("OUT_DIR").expect("OUT_DIR"))
        .status()
        .expect("Node.js is required to compile native TypeScript scripts");
    assert!(
        scripts_status.success(),
        "native TypeScript compilation failed"
    );
    use std::io::Write;
    // Keep one losslessly compressed native copy. No external compressor is required on Windows.
    let source = "../public/mascot/lumo.glb";
    println!("cargo:rerun-if-changed={source}");
    let path = std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR"));
    let file = std::fs::File::create(path.join("lumo.glb.gz")).expect("compressed model output");
    let mut encoder = flate2::write::GzEncoder::new(file, flate2::Compression::best());
    encoder
        .write_all(&std::fs::read(source).expect("Lumo model source"))
        .expect("compress Lumo model");
    encoder.finish().expect("finish model compression");
    println!("cargo:rerun-if-changed=src/voice/recognizer.swift");
    println!("cargo:rerun-if-changed=src/voice/transcript.swift");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let speech = path.join("lumo-speech");
        let target = std::env::var("TARGET").expect("target");
        let arch = if target.starts_with("aarch64") {
            "arm64"
        } else {
            "x86_64"
        };
        let status = std::process::Command::new("xcrun")
            .args([
                "swiftc",
                "-O",
                "-parse-as-library",
                "-target",
                &format!("{arch}-apple-macosx12.0"),
                "src/voice/recognizer.swift",
                "src/voice/transcript.swift",
                "-Xlinker",
                "-sectcreate",
                "-Xlinker",
                "__TEXT",
                "-Xlinker",
                "__info_plist",
                "-Xlinker",
                "Info.plist",
                "-o",
            ])
            .arg(&speech)
            .status()
            .expect("Swift compiler required for system speech");
        assert!(status.success(), "Apple speech helper compilation failed");
    }
    let windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    let mut attributes = tauri_build::Attributes::new();
    if windows {
        // Tauri normally links its manifest only into application binaries.
        // Unit tests also load rfd's TaskDialogIndirect import, which requires
        // Common Controls v6 before the test harness can even start.
        attributes = attributes
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    }
    tauri_build::try_build(attributes).expect("Tauri build configuration");
    if windows {
        println!("cargo:rerun-if-changed=windows-app-manifest.xml");
        // Keep one manifest per artifact, including the library unit tests.
        embed_resource::compile_for_everything("windows-app-manifest.rc", embed_resource::NONE)
            .manifest_required()
            .expect("Windows application and test manifest");
    }
}
