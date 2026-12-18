//! Derive data maps from intensity. No color profile is attached to vector or scalar data.
use crate::{document_png::encode_scanlines, glb_image::Image};
use std::{
    fs::{self, File},
    io::{BufWriter, Write},
    path::Path,
};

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
) -> Result<[usize; 2], Box<dyn std::error::Error>> {
    if !(0.0..=100.).contains(&strength)
        || !(0.0..=1.).contains(&roughness)
        || !(-2.0..=2.).contains(&contrast)
        || !(0.0..=1.).contains(&metallic)
    {
        return Err("强度范围 0..100，粗糙度和金属度 0..1，对比度 -2..2".into());
    }
    let meta = source.metadata()?;
    if !meta.is_file() || meta.len() > 128 * 1024 * 1024 {
        return Err("图片须小于 128 MiB".into());
    }
    let image = Image::decode(&fs::read(source)?)?;
    let [w, h] = image.size;
    let mut heights = Vec::with_capacity(w * h);
    for y in 0..h {
        for x in 0..w {
            let [r, g, b, _] = image.pixel(x, y);
            heights.push(((54 * r as u32 + 183 * g as u32 + 19 * b as u32 + 128) >> 8) as u8);
        }
    }
    drop(image);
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
    let mut save = |name: &str,
                    f: &dyn Fn(usize, usize) -> [u8; 3]|
     -> Result<(), Box<dyn std::error::Error>> {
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
        normal(
            (val(r, y) - val(l, y)) * strength,
            (val(x, b) - val(x, t)) * strength,
        )
    })
    .and_then(|_| {
        save("orm.png", &|x, y| {
            let rough = (roughness + (0.5 - val(x, y)) * contrast).clamp(0., 1.);
            [
                255,
                (rough * 255.).round() as u8,
                (metallic * 255.).round() as u8,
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
