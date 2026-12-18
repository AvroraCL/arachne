//! Derive data maps from intensity. No color profile is attached to vector or scalar data.
use crate::{document_png::encode_scanlines, glb_image::Image};
use std::{
    fs::{self, File},
    io::{BufWriter, Write},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

/// Explicit data maps take precedence over the legacy brightness estimate.
/// Real dimensions allow rectangular UV layouts with different U/V densities.
#[derive(Default)]
pub struct DerivedInputs {
    pub height_map: Option<PathBuf>,
    pub roughness_map: Option<PathBuf>,
    pub metallic_map: Option<PathBuf>,
    pub ao_map: Option<PathBuf>,
    pub size_m: Option<[f32; 2]>,
    pub relief_mm: Option<f32>,
    pub sobel: bool,
}

fn intensity(source: &Path, expected: Option<[usize; 2]>) -> Result<([usize; 2], Vec<u8>)> {
    let meta = source.metadata()?;
    if !meta.is_file() || meta.len() > 128 * 1024 * 1024 {
        return Err("图片须小于 128 MiB".into());
    }
    let image = Image::decode(&fs::read(source)?)?;
    let [w, h] = image.size;
    if let Some([ew, eh]) = expected.filter(|size| *size != image.size) {
        return Err(format!(
            "贴图尺寸不一致 {} 是 {w}×{h}，需要 {ew}×{eh}",
            source.display(),
        )
        .into());
    }
    let mut pixels = Vec::with_capacity(w * h);
    for y in 0..h {
        for x in 0..w {
            let [r, g, b, _] = image.pixel(x, y);
            pixels.push(((54 * r as u32 + 183 * g as u32 + 19 * b as u32 + 128) >> 8) as u8);
        }
    }
    Ok(([w, h], pixels))
}

fn slopes(size: [usize; 2], strength: f32, inputs: &DerivedInputs) -> Result<[f32; 2]> {
    let (Some([u, v]), Some(mm)) = (inputs.size_m, inputs.relief_mm) else {
        if inputs.size_m.is_some() || inputs.relief_mm.is_some() {
            return Err("真实尺寸 --size-m 和起伏 --relief-mm 需一起提供".into());
        }
        return Ok([strength; 2]);
    };
    // The central difference spans two texels.
    let scales = [
        mm * size[0] as f32 / (2000. * u),
        mm * size[1] as f32 / (2000. * v),
    ];
    if !u.is_finite()
        || !v.is_finite()
        || u <= 0.
        || v <= 0.
        || mm < 0.
        || scales.iter().any(|v| !v.is_finite() || *v > 1e12)
    {
        return Err("贴图物理宽高须为正，起伏不可为负，请核对单位".into());
    }
    Ok(scales)
}

fn normal(dx: f32, dy: f32) -> [u8; 3] {
    let f = 127.5 / (dx * dx + dy * dy + 1.).sqrt();
    [
        (-dx * f + 127.5).round() as u8,
        (dy * f + 127.5).round() as u8,
        (f + 127.5).round() as u8,
    ]
}

pub fn derive_maps(
    source: &Path,
    dir: &Path,
    strength: f32,
    roughness: f32,
    contrast: f32,
    metallic: f32,
    wrap: bool,
) -> Result<[usize; 2]> {
    derive_material_maps(
        source,
        dir,
        strength,
        roughness,
        contrast,
        metallic,
        wrap,
        &DerivedInputs::default(),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn derive_material_maps(
    source: &Path,
    dir: &Path,
    strength: f32,
    roughness: f32,
    contrast: f32,
    metallic: f32,
    wrap: bool,
    inputs: &DerivedInputs,
) -> Result<[usize; 2]> {
    if !(0.0..=100.).contains(&strength)
        || !(0.0..=1.).contains(&roughness)
        || !(-2.0..=2.).contains(&contrast)
        || !(0.0..=1.).contains(&metallic)
    {
        return Err("强度范围 0..100，粗糙度和金属度 0..1，对比度 -2..2".into());
    }
    let (size, base) = intensity(source, None)?;
    let [w, h] = size;
    let [sx, sy] = slopes(size, strength, inputs)?;
    let plane = |path: &Option<PathBuf>| -> Result<Option<Vec<u8>>> {
        path.as_ref()
            .map(|p| intensity(p, Some(size)).map(|(_, values)| values))
            .transpose()
    };
    let height_map = plane(&inputs.height_map)?;
    let heights = height_map.as_deref().unwrap_or(&base);
    let rough_map = plane(&inputs.roughness_map)?;
    let metal_map = plane(&inputs.metallic_map)?;
    let ao_map = plane(&inputs.ao_map)?;
    let val = |x: usize, y: usize| heights[y * w + x] as f32 / 255.;
    let adj = |i: usize, n: usize| {
        if wrap {
            ((i + n - 1) % n, (i + 1) % n)
        } else {
            (i.saturating_sub(1), (i + 1).min(n - 1))
        }
    };
    fs::create_dir(dir).map_err(|e| format!("请指定新的输出目录：{e}"))?;
    let mut created = Vec::new();
    let mut save = |name: &str, f: &dyn Fn(usize, usize) -> [u8; 3]| -> Result<()> {
        let file = dir.join(name);
        let mut out = BufWriter::new(File::create_new(&file)?);
        created.push(file);
        let mut info = png::Info::with_size(w as u32, h as u32);
        info.color_type = png::ColorType::Rgb;
        encode_scanlines(info, &mut out, |output| {
            let mut row = vec![0; w * 3];
            for y in 0..h {
                for (x, p) in row.chunks_exact_mut(3).enumerate() {
                    p.copy_from_slice(&f(x, y));
                }
                output.write_all(&row)?;
            }
            Ok(())
        })?;
        out.flush()?;
        Ok(())
    };
    let result = save("normal.png", &|x, y| {
        let (l, r) = adj(x, w);
        let (t, b) = adj(y, h);
        let mut du = val(r, y) - val(l, y);
        let mut dv = val(x, b) - val(x, t);
        if inputs.sobel {
            let [lt, rt, lb, rb] = [val(l, t), val(r, t), val(l, b), val(r, b)];
            du = (2. * du + rt - lt + rb - lb) * 0.25;
            dv = (2. * dv + lb - lt + rb - rt) * 0.25;
        }
        normal(du * sx, dv * sy)
    })
    .and_then(|_| {
        save("orm.png", &|x, y| {
            let i = y * w + x;
            let rough = rough_map.as_ref().map_or_else(
                || {
                    let value =
                        (roughness + (0.5 - base[i] as f32 / 255.) * contrast).clamp(0., 1.);
                    (value * 255.).round() as u8
                },
                |v| v[i],
            );
            [
                ao_map.as_ref().map_or(255, |v| v[i]),
                rough,
                metal_map
                    .as_ref()
                    .map_or((metallic * 255.).round() as u8, |v| v[i]),
            ]
        })
    });
    if let Err(e) = result {
        for file in created {
            let _ = fs::remove_file(file);
        }
        let _ = fs::remove_dir(dir);
        return Err(e);
    }
    Ok([w, h])
}

#[test]
fn flat_is_neutral_and_gradients_keep_direction() {
    assert_eq!(normal(0., 0.), [128, 128, 255]);
    assert!(normal(1., 0.)[0] < 128);
    assert!(normal(0., 1.)[1] > 128);
}

#[test]
fn physical_scale_uses_texel_pitch_and_masks_are_independent() -> Result<()> {
    use crate::document_png::encode;
    let temp = std::env::temp_dir().join(format!("arachne-derive-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&temp)?;
    let png = |name: &str, w: u32, data: &[u8]| -> Result<PathBuf> {
        let path = temp.join(name);
        let mut info = png::Info::with_size(w, 1);
        info.color_type = png::ColorType::Grayscale;
        fs::write(&path, encode(info, false, |_| data)?)?;
        Ok(path)
    };
    let source = png("base.png", 3, &[0, 50, 255])?;
    let mut inputs = DerivedInputs {
        height_map: Some(png("height.png", 3, &[128; 3])?),
        roughness_map: Some(png("rough.png", 3, &[0, 77, 255])?),
        metallic_map: Some(png("metal.png", 3, &[0, 112, 255])?),
        ao_map: Some(png("ao.png", 3, &[0, 182, 255])?),
        size_m: Some([2., 4.]),
        relief_mm: Some(10.),
        sobel: true,
    };
    assert_eq!(slopes([400, 400], 1., &inputs)?, [1., 0.5]);
    let output = temp.join("maps");
    derive_material_maps(&source, &output, 1., 0.5, 0.4, 0., false, &inputs)?;
    let map = |file: &str| -> Result<[u8; 4]> {
        Ok(Image::decode(&fs::read(output.join(file))?)?.pixel(1, 0))
    };
    assert_eq!(map("normal.png")?, [128, 128, 255, 255]);
    assert_eq!(map("orm.png")?, [182, 77, 112, 255]);
    assert!(derive_maps(&source, &output, 1., 0.5, 0.4, 0., true).is_err());
    inputs.ao_map = Some(png("wrong.png", 2, &[0, 1])?);
    let invalid = temp.join("invalid");
    assert!(derive_material_maps(&source, &invalid, 1., 0.5, 0.4, 0., true, &inputs).is_err());
    assert!(!invalid.exists());
    inputs.size_m = Some([0., 1.]);
    assert!(slopes([1, 1], 1., &inputs).is_err());
    fs::remove_dir_all(temp)?;
    Ok(())
}
