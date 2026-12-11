//! Validate the shipped drawing library directly with the platform loader.

use std::error::Error;
use std::path::Path;

pub(crate) fn check<'a>(
    kernel: &Path,
    required: impl IntoIterator<Item = &'a Path>,
) -> Result<(), Box<dyn Error>> {
    for path in required {
        if !path.is_file() {
            return Err(format!("内置运行时不完整：{}", path.display()).into());
        }
    }

    // The launcher supplies the library inside its own release. Use an
    // absolute pathname so the platform loader opens that file directly.
    let path = kernel
        .canonicalize()
        .map_err(|error| format!("找不到内置绘制库：{}（{error}）", kernel.display()))?;
    let library = unsafe { libloading::Library::new(path) }
        .map_err(|error| format!("内置绘制库无法加载：{error}"))?;
    for symbol in [
        "arachne_inverse_smooth_grid_v1",
        "arachne_rasterize_uv_brush_v1",
    ] {
        // Only resolve the export. The preflight never invokes either routine.
        unsafe { library.get::<unsafe extern "C" fn()>(symbol.as_bytes()) }
            .map_err(|error| format!("内置绘制库缺少 {symbol}：{error}"))?;
    }
    let signature = unsafe {
        library.get::<unsafe extern "C" fn() -> u64>(b"arachne_workbench_signature_v1")
    }.map_err(|_| "绘制库过旧，缺少版本信息，请重新构建原生组件")?;
    if unsafe { signature() } != arachne_paint::arachne_workbench_signature_v1() {
        return Err("Rust 工具与绘制库版本不匹配，请重新构建原生组件".into());
    }
    Ok(())
}
