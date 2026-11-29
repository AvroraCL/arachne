//! Draw the original UV guide from the registered material's frozen atlas.

use crate::document_png::encode_scanlines;
use crate::glb_surface_cache::{member, ATLAS};
use crate::registration_cache::CacheReader;
use png::{ColorType, Info};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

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

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn mapping_path(cache: &Path, material: &str, expected_uv: Option<&str>) -> Result<PathBuf> {
    let report: Report = serde_json::from_slice(&fs::read(cache.join("geometry_report.json"))?)?;
    if !report.uv_unchanged || expected_uv.is_some_and(|hash| hash != report.uv_before_sha256) {
        return Err("UV 参考与登记模型的原 UV 不一致".into());
    }
    let material = report
        .materials
        .iter()
        .find(|slot| slot.name == material)
        .ok_or("登记缓存缺少当前材质的原 UV")?;
    Ok(cache
        .join("mapping")
        .join(format!("{}.npz", member(&material.file)?)))
}

pub fn write_uv_guide(
    cache: &Path,
    material: &str,
    expected_uv: Option<&str>,
    output: impl Write,
) -> Result<()> {
    let mapping = mapping_path(cache, material, expected_uv)?;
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

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PickSource {
    cache_run: PathBuf,
    material: String,
    binding_fingerprint: String,
    uv_sha256: Option<String>,
}

#[derive(Deserialize)]
struct PickRequest {
    id: u64,
    source: PickSource,
    uv: [f64; 2],
}

#[derive(Serialize)]
#[serde(untagged)]
enum PickReply {
    Success { id: u64, code: u8 },
    Error { id: u64, error: String },
}

fn pick_code(cells: &[u8], size: usize, [u, v]: [f64; 2]) -> u8 {
    let x = ((u * size as f64) as usize).min(size - 1);
    let bottom = (((1.0 - v) * size as f64) as usize).min(size - 1);
    // The guide's rows are top-down, while the original atlas rows are bottom-up.
    let flags = cells[(size - 1 - bottom) * size + x];
    if flags & 2 != 0 {
        1
    } else if flags & 4 != 0 {
        2
    } else if flags & 1 != 0 {
        0
    } else {
        3
    }
}

fn pick_request(
    cache: &mut Option<(PickSource, Vec<u8>)>,
    source: PickSource,
    uv: [f64; 2],
) -> Result<u8> {
    if !uv.iter().all(|value| (0.0..=1.0).contains(value)) {
        return Err("表面 UV 坐标无效".into());
    }
    if let Some((current, cells)) = cache {
        if current == &source {
            return Ok(pick_code(cells, ATLAS, uv));
        }
    }
    let mapping = mapping_path(
        &source.cache_run,
        &source.material,
        source.uv_sha256.as_deref(),
    )?;
    let cells = CacheReader::open(&mapping)?.uv_guide_cells(ATLAS, 1)?;
    let code = pick_code(&cells, ATLAS, uv);
    *cache = Some((source, cells));
    Ok(code)
}

pub fn serve_uv_picks(input: impl BufRead, mut output: impl Write) -> Result<()> {
    let mut cache = None;
    for line in input.lines() {
        let PickRequest { id, source, uv } = serde_json::from_str(&line?)?;
        let reply = match pick_request(&mut cache, source, uv) {
            Ok(code) => PickReply::Success { id, code },
            Err(error) => PickReply::Error {
                id,
                error: error.to_string(),
            },
        };
        serde_json::to_writer(&mut output, &reply)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_use_original_row_boundaries_and_protection_precedence() {
        let cells = [1, 4, 6, 0, 5, 0, 0, 0, 2, 0, 0, 0, 0, 3, 1, 7];
        assert_eq!(pick_code(&cells, 4, [0.0, 0.0]), 0);
        assert_eq!(pick_code(&cells, 4, [0.25, 0.0]), 2);
        assert_eq!(pick_code(&cells, 4, [0.5, 0.0]), 1);
        assert_eq!(pick_code(&cells, 4, [1.0, 0.0]), 3);
        assert_eq!(pick_code(&cells, 4, [1.0, 1.0]), 1);
        assert_eq!(pick_code(&cells, 4, [0.0, 0.5]), 2);
        assert_eq!(pick_code(&cells, 4, [0.0, 0.75]), 1);
        assert_eq!(pick_code(&cells, 4, [0.0, 1.0]), 3);
    }
}
