fn main() {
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
