fn main() {
    for source in [
        "browser-events",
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
    println!("cargo:rerun-if-env-changed=VITE_LUMO_API");
    println!("cargo:rerun-if-env-changed=LUMO_UPDATE_SERVICE");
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
    tauri_build::build()
}
