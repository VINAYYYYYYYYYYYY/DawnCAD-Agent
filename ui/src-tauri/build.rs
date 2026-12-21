fn main() {
    // Switching between the production and dev TAURI_CONFIG overrides must
    // recompile the generated Tauri context (identifier/productName).
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    tauri_build::build()
}
