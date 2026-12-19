fn main() {
    println!("cargo:rerun-if-changed=metalfx.m");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    cc::Build::new()
        .file("metalfx.m")
        .flag("-fobjc-arc")
        .cargo_metadata(false)
        .compile("arachne_metalfx");
    println!(
        "cargo:rustc-link-search=native={}",
        std::env::var("OUT_DIR").unwrap()
    );
    println!("cargo:rustc-link-arg-bin=arachne-paint-tools=-Wl,-weak_framework,MetalFX");
}
