use std::env;
use std::ffi::OsStr;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::Command;

fn unpack(tar: &OsStr, release: &str, output: &Path) -> PathBuf {
    let archive = format!("{}.tar.xz", release);
    println!("cargo:rerun-if-changed={}", archive);
    let input = File::open(&archive).unwrap_or_else(|e| panic!("cannot open {}: {}", archive, e));
    // Set the directory through the OS so tar need not interpret Windows paths.
    let status = Command::new(tar)
        .args(["-xJf", "-"])
        .current_dir(output)
        .stdin(input)
        .status()
        .unwrap_or_else(|e| panic!("cannot start {:?} to extract {}: {}", tar, archive, e));
    assert!(status.success(), "could not extract {}", archive);
    output.join(release)
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=ARACHNE_TAR");
    let tar = env::var_os("ARACHNE_TAR")
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| "tar".into());
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let source = unpack(&tar, "freetype-2.14.3", &output);
    let png = unpack(&tar, "libpng-1.6.59", &output);
    let zlib = PathBuf::from(env::var_os("DEP_Z_INCLUDE").expect("libz-sys include directory"));
    std::fs::copy(
        png.join("scripts/pnglibconf.h.prebuilt"),
        png.join("pnglibconf.h"),
    )
    .unwrap();
    let mut cc = cc::Build::new();
    cc.include(source.join("include"))
        .include(&png)
        .include(&zlib)
        .define("FT2_BUILD_LIBRARY", None)
        .define("FT_CONFIG_OPTION_USE_PNG", None)
        .define("FT_CONFIG_OPTION_SYSTEM_ZLIB", None)
        .warnings(false);
    // Compile the upstream single-object modules, including PNG strikes.
    let components = [
        "autofit/autofit",
        "base/ftbase",
        "base/ftbbox",
        "base/ftbdf",
        "base/ftbitmap",
        "base/ftcid",
        "base/ftdebug",
        "base/ftfstype",
        "base/ftgasp",
        "base/ftglyph",
        "base/ftgxval",
        "base/ftinit",
        "base/ftmm",
        "base/ftotval",
        "base/ftpatent",
        "base/ftpfr",
        "base/ftstroke",
        "base/ftsynth",
        "base/ftsystem",
        "base/fttype1",
        "base/ftwinfnt",
        "bdf/bdf",
        "bzip2/ftbzip2",
        "cache/ftcache",
        "cff/cff",
        "cid/type1cid",
        "gzip/ftgzip",
        "lzw/ftlzw",
        "pcf/pcf",
        "pfr/pfr",
        "psaux/psaux",
        "pshinter/pshinter",
        "psnames/psnames",
        "raster/raster",
        "sdf/sdf",
        "svg/svg",
        "sfnt/sfnt",
        "smooth/smooth",
        "truetype/truetype",
        "type1/type1",
        "type42/type42",
        "winfonts/winfnt",
    ];
    for component in components {
        cc.file(source.join("src").join(component).with_extension("c"));
    }
    cc.compile("freetype");

    let mut cc = cc::Build::new();
    cc.include(&png)
        .include(&zlib)
        .define("PNG_ARM_NEON_OPT", "0")
        .warnings(false);
    for file in [
        "png", "pngerror", "pngget", "pngmem", "pngpread", "pngread", "pngrio", "pngrtran",
        "pngrutil", "pngset", "pngtrans", "pngwio", "pngwrite", "pngwtran", "pngwutil",
    ] {
        cc.file(png.join(file).with_extension("c"));
    }
    cc.compile("freetype_png");
}
