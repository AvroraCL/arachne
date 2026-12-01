//! Draw the original UV guide from the registered material's frozen atlas.

use crate::document_png::encode_scanlines;
use crate::glb_surface_cache::ATLAS;
use crate::live_inputs::{LiveFiles, PreviewJob};
use crate::preview_wire::write_live_reply;
use crate::registration_cache::{CacheReader, MappingReport};
use png::{ColorType, Info};
use serde::Deserialize;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

const SIDE: usize = 1024;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn mapping_path(cache: &Path, material: &str, expected_uv: Option<&str>) -> Result<PathBuf> {
    let report = MappingReport::read(cache)?;
    if !report.uv_unchanged
        || report.uv_before_sha256.is_none()
        || expected_uv.is_some_and(|hash| Some(hash) != report.uv_before_sha256.as_deref())
    {
        return Err("UV 参考与登记模型的原 UV 不一致".into());
    }
    report.atlas_path(cache, material)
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
struct PickInput {
    source: PickSource,
    uv: [f64; 2],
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
    let mut files = LiveFiles::default();
    for line in input.lines() {
        let job = PreviewJob::from_line(&line?)?;
        let id = job.id;
        if job.check_inputs {
            if let Err(error) = files.verify(&job.config) {
                write_live_reply(&mut output, id, error.as_bytes(), true, false)?;
                continue;
            }
        }
        let config: PickInput = serde_json::from_value(job.config)?;
        match pick_request(&mut cache, config.source, config.uv) {
            Ok(code) => write_live_reply(&mut output, id, &[code], false, false)?,
            Err(error) => {
                write_live_reply(&mut output, id, error.to_string().as_bytes(), true, false)?
            }
        }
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
