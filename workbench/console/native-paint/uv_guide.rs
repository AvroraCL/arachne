//! Draw the original UV guide from the registered material's frozen atlas.

use crate::document_png::encode_scanlines;
use crate::glb_surface_cache::{member, ATLAS};
use crate::registration_cache::CacheReader;
use png::{ColorType, Info};
use serde::Deserialize;
use std::fs;
use std::io::Write;
use std::path::Path;

const SIDE: usize = 1024;

#[derive(Deserialize)]
struct Report {
    uv_unchanged: bool,
    uv_before_sha256: String,
    materials: Vec<Material>,
}

#[derive(Deserialize)]
struct Material {
    name: String,
    file: String,
}

pub fn write_uv_guide(
    cache: &Path,
    material: &str,
    expected_uv: Option<&str>,
    output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let report: Report = serde_json::from_slice(&fs::read(cache.join("geometry_report.json"))?)?;
    if !report.uv_unchanged || expected_uv.is_some_and(|hash| hash != report.uv_before_sha256) {
        return Err("UV 参考与登记模型的原 UV 不一致".into());
    }
    let material = report
        .materials
        .iter()
        .find(|slot| slot.name == material)
        .ok_or("登记缓存缺少当前材质的原 UV")?;
    let mapping = cache
        .join("mapping")
        .join(format!("{}.npz", member(&material.file)?));
    let cells = CacheReader::open(&mapping)?.uv_guide_cells(ATLAS, ATLAS / SIDE)?;
    let mut info = Info::with_size(SIDE as u32, SIDE as u32);
    info.color_type = ColorType::Rgba;
    encode_scanlines(info, output, |png| {
        let mut row = [[0u8; 4]; SIDE];
        for y in 0..SIDE {
            for (x, pixel) in row.iter_mut().enumerate() {
                let i = y * SIDE + x;
                let flags = cells[i];
                *pixel = if flags & 4 != 0 {
                    [253, 100, 115, 112]
                } else if flags & 2 != 0 {
                    [244, 170, 68, 105]
                } else if flags & 1 != 0
                    && (x == 0
                        || x == SIDE - 1
                        || y == 0
                        || y == SIDE - 1
                        || [i - 1, i + 1, i - SIDE, i + SIDE]
                            .iter()
                            .any(|&n| cells[n] & 1 == 0))
                {
                    [167, 219, 253, 234]
                } else {
                    [0; 4]
                };
            }
            png.write_all(row.as_flattened())?;
        }
        Ok(())
    })?;
    Ok(())
}
