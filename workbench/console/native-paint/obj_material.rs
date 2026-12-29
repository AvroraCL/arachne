//! Resolve uploaded MTL files and embed their paintable channels in the OBJ GLB.

use crate::bicubic_resize::{bilinear_gray, resize, Kernel};
use crate::document_png::{encode, luma_byte};
use crate::glb_image::Image;
use crate::obj_import::{statements, values, GlbBuilder};
use crate::obj_input::Result;
use caseless::Caseless;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use unicode_normalization::UnicodeNormalization;

type Material = HashMap<String, String>;
pub(crate) type Attachments = HashMap<String, PathBuf>;

fn name_key(name: &str) -> String {
    // Exporters quote either the whole reference or just the basename.
    // Only remove paired delimiters so apostrophes in names survive.
    fn unquote(text: &str) -> &str {
        ['"', '\''].into_iter()
            .find_map(|quote| text.strip_prefix(quote)?.strip_suffix(quote))
            .unwrap_or(text)
    }
    let base = unquote(name.trim()).rsplit(['\\', '/']).next().unwrap_or("");
    unquote(base).nfc().default_case_fold().collect()
}

pub(crate) fn attachment_paths(files: impl IntoIterator<Item = (String, PathBuf)>) -> Result<Attachments> {
    let mut paths = Attachments::new();
    for (name, path) in files {
        if paths.insert(name_key(&name), path).is_some() {
            return Err("配套文件不能重名".into());
        }
    }
    Ok(paths)
}

fn library_names(text: &str) -> Result<Vec<String>> {
    let mut names = Vec::new();
    let mut pending = String::new();
    let mut quote = None;
    let mut active = false;
    // Backslashes in an OBJ library reference are Windows path separators.
    // A separator can precede a quoted basename. An apostrophe within a
    // path component, as in O'Neil, belongs to the name.
    for char in text.chars() {
        if let Some(delimiter) = quote {
            if char == delimiter { quote = None; }
            else { pending.push(if char == '\\' { '/' } else { char }); }
        } else if char == '"' || (char == '\'' && (!active || pending.ends_with('/'))) {
            quote = Some(char);
            active = true;
        } else if matches!(char, ' ' | '\t' | '\r' | '\n') {
            if active { names.push(std::mem::take(&mut pending)); }
            active = false;
        } else {
            pending.push(if char == '\\' { '/' } else { char });
            active = true;
        }
    }
    if quote.is_some() { return Err("MTL 文件名的引号未闭合".into()); }
    if active { names.push(pending); }
    Ok(names)
}

pub(crate) fn read_materials(
    libraries: &[String], files: &Attachments, preserve: bool,
) -> Result<HashMap<String, Material>> {
    let mut loaded = HashSet::new();
    let mut materials = HashMap::new();
    for entry in libraries.iter().filter(|entry| loaded.insert(entry.as_str())) {
        // A basename lookup on "a.mtl dir/b.mtl" matches b.mtl and silently
        // skips the first library. Keep unquoted spaces in a single uploaded
        // filename unless a preceding token already names a complete library.
        let direct = files.contains_key(&name_key(entry));
        let names = if direct && !entry.contains(['/', '\\']) {
            vec![entry.clone()]
        } else {
            let names = library_names(entry)?;
            let multiple = names.iter().rev().skip(1).any(|name| name_key(name).ends_with(".mtl"));
            if direct && !multiple { vec![entry.clone()] } else { names }
        };
        for name in names {
            let Some(path) = files.get(&name_key(&name)) else {
                if preserve {
                    return Err(format!("缺少 MTL「{name}」，请连同 OBJ 一起选择，或关闭「保留源贴图」").into());
                }
                continue;
            };
            let mut current: Option<String> = None;
            statements(path, |kind, text| {
                if kind == "newmtl" {
                    let name = text.trim_matches('"').to_owned();
                    materials.entry(name.clone()).or_insert_with(Material::new);
                    current = Some(name);
                } else if let Some(name) = &current {
                    materials.get_mut(name).unwrap().insert(kind.to_owned(), text.to_owned());
                }
                Ok(())
            })?;
        }
    }
    Ok(materials)
}

fn load_map(reference: Option<&str>, files: &Attachments) -> Result<Option<Image>> {
    let Some(reference) = reference.filter(|value| !value.is_empty()) else { return Ok(None); };
    // Looking up a basename first would silently drop options before a directory.
    if reference.starts_with('-') && reference.contains(char::is_whitespace) {
        return Err("MTL 贴图选项暂不能转换，请改用普通图片引用或关闭「保留源贴图」".into());
    }
    let Some(path) = files.get(&name_key(reference)) else {
        return Err(format!("缺少贴图「{reference}」，请连同 OBJ 一起选择，或关闭「保留源贴图」").into());
    };
    let file = fs::read(path)?;
    Ok(Some(Image::decode(&file).map_err(|error| format!("MTL 贴图「{reference}」：{error}"))?))
}

fn encode_texture<'a>(
    output: &mut GlbBuilder, name: &str, suffix: &str, [width, height]: [usize; 2],
    format: png::ColorType, row: impl Fn(usize) -> &'a [u8],
) -> Result<Value> {
    let mut info = png::Info::with_size(width as u32, height as u32);
    info.color_type = format;
    let bytes = encode(info, false, row)?;
    output.texture(format!("{name} · {suffix}"), &bytes)
}

fn write_rgb_texture(output: &mut GlbBuilder, name: &str, suffix: &str, img: &Image) -> Result<Value> {
    let [width, height] = img.size;
    let rgb: Vec<_> = (0..height).flat_map(|y| (0..width).map(move |x| {
        let [r, g, b, _] = img.pixel(x, y);
        [r, g, b]
    })).collect();
    encode_texture(output, name, suffix, img.size, png::ColorType::Rgb,
        |row| rgb[row * width..(row + 1) * width].as_flattened())
}

// Packing maps into one texture must retain the finer grid on each axis.
fn packed_size(a: &Option<Image>, b: &Option<Image>) -> Option<[usize; 2]> {
    a.iter().chain(b).map(|image| image.size)
        .reduce(|[w, h], [x, y]| [w.max(x), h.max(y)])
}

fn gray_map(image: &Image, size: [usize; 2]) -> Vec<u8> {
    bilinear_gray(image.size, size, |x, y| {
        let [r, g, b, _] = image.pixel(x, y);
        luma_byte([r,g,b])
    })
}

pub(crate) fn write_material(
    output: &mut GlbBuilder, name: &str, material: Option<&Material>, files: &Attachments, with_maps: bool,
) -> Result<Value> {
    let get = |key: &str| material.and_then(|value| value.get(key)).map(String::as_str);
    let scalar = |key, default| -> Result<f64> {
        get(key).map_or(Ok(default), |value| Ok(values(value, 1)?[0].clamp(0., 1.)))
    };
    let rgb = |source| -> Result<[f64; 3]> {
        let v = values(source, 3)?;
        Ok([v[0], v[1], v[2]].map(|part| part.clamp(0., 1.)))
    };
    let [r,g,b] = rgb(get("Kd").unwrap_or(".65 .65 .65"))?;
    let opacity = scalar("d", 1. - scalar("Tr", 0.)?)?;
    let specular = values(get("Ns").unwrap_or("6"), 1)?[0].max(0.);
    let mut pbr = json!({"baseColorFactor":[r,g,b,opacity], "metallicFactor":scalar("Pm", 0.)?,
        "roughnessFactor":scalar("Pr", (2. / (2. + specular)).sqrt())?});
    let mut result = json!({"name":name});
    if let Some(emission) = get("Ke") { result["emissiveFactor"] = json!(rgb(emission)?); }
    let mut blend = opacity < 1.;
    if with_maps {
        let load = |channel| load_map(get(channel), files);
        let base = load("map_Kd")?;
        let alpha = load("map_d")?;
        if let Some([width, height]) = packed_size(&base, &alpha) {
            let mask = alpha.as_ref().map(|image| gray_map(image, [width, height]));
            let mut rgba = vec![[255; 4]; width * height];
            if let Some(image) = &base {
                let [w, h] = image.size;
                resize(|y, row| {
                    for (x, pixel) in row.iter_mut().enumerate() { *pixel = image.pixel(x, y); }
                }, image.size, [width, height], [0., 0., w as f32, h as f32], Kernel::Bilinear,
                    |i, pixel| rgba[i] = pixel);
            }
            if let Some(mask) = mask {
                for (pixel, value) in rgba.iter_mut().zip(mask) {
                    pixel[3] = (u16::from(pixel[3]) * u16::from(value) / 255) as u8;
                }
            }
            blend |= rgba.iter().any(|pixel| pixel[3] < 255);
            pbr["baseColorTexture"] = encode_texture(output, name, "基础色", [width, height], png::ColorType::Rgba,
                |row| rgba[row * width..(row + 1) * width].as_flattened())?;
        }
        drop((base, alpha));
        if let Some(normal) = load("norm")? {
            result["normalTexture"] = write_rgb_texture(output, name, "法线", &normal)?;
        }
        let metal = load("map_Pm")?;
        let rough = load("map_Pr")?;
        if let Some([width, height]) = packed_size(&metal, &rough) {
            let rough_pixels = rough.as_ref().map(|image| gray_map(image, [width, height]));
            let metal_pixels = metal.as_ref().map(|image| gray_map(image, [width, height]));
            let pixels: Vec<_> = (0..width * height).map(|id| [255,
                rough_pixels.as_ref().map_or(255, |v| v[id]), metal_pixels.as_ref().map_or(255, |v| v[id])
            ]).collect();
            pbr["metallicRoughnessTexture"] = encode_texture(output, name, "粗糙度和金属度", [width, height], png::ColorType::Rgb,
                |row| pixels[row * width..(row + 1) * width].as_flattened())?;
            if metal.is_some() && get("Pm").is_none() { pbr["metallicFactor"] = json!(1.); }
            if rough.is_some() && get("Pr").is_none() { pbr["roughnessFactor"] = json!(1.); }
        }
        drop((metal, rough));
        if let Some(emission) = load("map_Ke")? {
            if get("Ke").is_none() { result["emissiveFactor"] = json!([1.,1.,1.]); }
            result["emissiveTexture"] = write_rgb_texture(output, name, "自发光", &emission)?;
        }
    }
    if blend { result["alphaMode"] = json!("BLEND"); }
    result["pbrMetallicRoughness"] = pbr;
    Ok(result)
}
