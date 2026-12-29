//! Resolve uploaded MTL files and embed their paintable channels in the OBJ GLB.

use crate::bicubic_resize::{bilinear_gray, resize, Kernel};
use crate::document_png::{encode_scanlines, luma_byte};
use crate::glb_image::Image;
use crate::obj_import::{statements, values, GlbBuilder};
use crate::obj_input::Result;
use caseless::Caseless;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;
use unicode_normalization::UnicodeNormalization;

// A property may override an earlier library's value. Keep its own MTL
// directory with it so relative maps continue to refer to the declaring file.
type Material = HashMap<String, (String, Rc<str>)>;
pub(crate) type Attachments = HashMap<String, PathBuf>;

fn name_key(directory: &str, name: &str) -> String {
    // Exporters quote either the whole reference or just the basename.
    // Only remove paired delimiters so apostrophes in names survive.
    fn unquote(text: &str) -> &str {
        ['"', '\''].into_iter()
            .find_map(|quote| text.strip_prefix(quote)?.strip_suffix(quote))
            .unwrap_or(text)
    }
    // These are lookup keys only. No reference is ever joined to a disk path.
    let name = unquote(name.trim());
    let mut parts = Vec::new();
    if !directory.is_empty() && !name.starts_with(['/', '\\']) {
        parts.extend(directory.split('/'));
    }
    for part in name.split(['\\', '/']) {
        match unquote(part) {
            "" | "." => (),
            ".." if parts.last().is_some_and(|p| *p != "..") => { parts.pop(); }
            value => parts.push(value),
        }
    }
    parts.join("/").nfc().default_case_fold().collect()
}

fn lookup<'a>(files: &'a Attachments, key: &str) -> Option<&'a str> {
    if let Some((exact, _)) = files.get_key_value(key) { return Some(exact); }
    // Flat selections have no directory information. Never choose one of
    // several possible files, even when the caller supplied them in order.
    let leaf = key.rsplit('/').next()?;
    let mut options = files.keys().filter(|k| k.rsplit('/').next() == Some(leaf));
    let candidate = options.next()?;
    options.next().is_none().then_some(candidate)
}

fn claim<'a>(claims: &mut HashMap<&'a str, String>, file: &'a str, requested: String) -> Result<()> {
    // A flat upload may be named both "map.png" and "tex/map.png" in
    // older exports. Still reject two distinct qualified paths for one file.
    if !file.contains('/') && !requested.contains('/') { return Ok(()); }
    if let Some(previous) = claims.get(file) {
        if previous != &requested {
            return Err(format!("不同目录引用同名文件「{file}」，请分别提供对应文件").into());
        }
    } else {
        claims.insert(file, requested);
    }
    Ok(())
}

pub(crate) fn attachment_paths(files: impl IntoIterator<Item = (String, PathBuf)>) -> Result<Attachments> {
    let mut paths = Attachments::new();
    for (name, path) in files {
        if paths.insert(name_key("", &name), path).is_some() {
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
    let mut claims = HashMap::new();
    let mut materials = HashMap::new();
    for entry in libraries.iter().filter(|entry| loaded.insert(entry.as_str())) {
        // A basename lookup on "a.mtl dir/b.mtl" matches b.mtl and silently
        // skips the first library. Keep unquoted spaces in a single uploaded
        // filename unless a preceding token already names a complete library.
        let direct = lookup(files, &name_key("", entry)).is_some();
        let names = if direct && !entry.contains(['/', '\\']) {
            vec![entry.clone()]
        } else {
            let names = library_names(entry)?;
            let multiple = names.iter().rev().skip(1).any(|name| name_key("", name).ends_with(".mtl"));
            if direct && !multiple { vec![entry.clone()] } else { names }
        };
        for name in names {
            let requested = name_key("", &name);
            let Some(file) = lookup(files, &requested) else {
                if preserve {
                    return Err(format!("缺少 MTL「{name}」，请连同 OBJ 一起选择，或关闭「保留源贴图」").into());
                }
                continue;
            };
            let library = if file.contains('/') { file } else { &requested };
            let directory: Rc<str> = library.rsplit_once('/').map_or("", |(dir, _)| dir).into();
            claim(&mut claims, file, requested)?;
            let mut current: Option<String> = None;
            statements(&files[file], |kind, text| {
                if kind == "newmtl" {
                    let name = text.trim_matches('"').to_owned();
                    materials.entry(name.clone()).or_insert_with(Material::new);
                    current = Some(name);
                } else if let Some(name) = &current {
                    materials.get_mut(name).unwrap().insert(kind.to_owned(), (text.to_owned(), directory.clone()));
                }
                Ok(())
            })?;
        }
    }
    Ok(materials)
}

// Only remember GLB references during a single import. Color and channel
// factors belong to each material, and decoded pixels can be released at once.
type Pair<'a> = (Option<&'a str>, Option<&'a str>);

#[derive(Default)]
pub(crate) struct TextureCache<'a> {
    claims: HashMap<&'a str, String>,
    base: HashMap<Pair<'a>, (Value, bool)>,
    metal_rough: HashMap<Pair<'a>, Value>,
    normal: HashMap<&'a str, Value>,
    emission: HashMap<&'a str, Value>,
}

fn cached<K: Eq + std::hash::Hash, V: Clone>(
    cache: &mut HashMap<K, V>, key: K, build: impl FnOnce() -> Result<V>,
) -> Result<V> {
    use std::collections::hash_map::Entry;
    Ok(match cache.entry(key) {
        Entry::Occupied(entry) => entry.get().clone(),
        Entry::Vacant(entry) => entry.insert(build()?).clone(),
    })
}

fn map_key<'a>(
    property: Option<&(String, Rc<str>)>, files: &'a Attachments, claims: &mut HashMap<&'a str, String>,
) -> Result<Option<&'a str>> {
    let Some((reference, directory)) = property.filter(|(value, _)| !value.is_empty()) else { return Ok(None); };
    // Looking up a basename first would silently drop options before a directory.
    let requested = name_key(directory, reference);
    let found = lookup(files, &requested);
    if reference.starts_with('-') && reference.contains(char::is_whitespace)
        && (found.is_none() || reference.contains(['/', '\\'])) {
        return Err("MTL 贴图选项暂不能转换，请改用普通图片引用或关闭「保留源贴图」".into());
    }
    let Some(key) = found else {
        return Err(format!("缺少贴图「{reference}」，请连同 OBJ 一起选择，或关闭「保留源贴图」").into());
    };
    claim(claims, key, requested)?;
    Ok(Some(key))
}

fn encode_rows(
    output: &mut GlbBuilder, name: &str, suffix: &str, [width, height]: [usize; 2],
    format: png::ColorType, mut row: impl FnMut(usize, &mut dyn std::io::Write) -> std::io::Result<()>,
) -> Result<Value> {
    let mut info = png::Info::with_size(width as u32, height as u32);
    info.color_type = format;
    let mut bytes = Vec::new();
    encode_scanlines(info, &mut bytes, |stream| {
        for y in 0..height { row(y, stream)?; }
        Ok(())
    })?;
    output.texture(format!("{name} · {suffix}"), &bytes)
}

fn write_rgb_texture(output: &mut GlbBuilder, name: &str, suffix: &str, img: &Image) -> Result<Value> {
    let mut row = vec![[0; 3]; img.size[0]];
    encode_rows(output, name, suffix, img.size, png::ColorType::Rgb, |y, stream| {
        for (x, pixel) in row.iter_mut().enumerate() {
            let [r, g, b, _] = img.pixel(x, y);
            *pixel = [r, g, b];
        }
        stream.write_all(row.as_flattened())
    })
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

fn write_base(
    output: &mut GlbBuilder, name: &str, base: Option<Image>, alpha: Option<Image>,
) -> Result<(Value, bool)> {
    let [width, height] = packed_size(&base, &alpha).ok_or("缺少基础色或透明度贴图")?;
    let mask = alpha.as_ref().map(|image| gray_map(image, [width, height]));
    drop(alpha);
    // Only the resampled case needs another complete RGBA buffer.
    let mut scaled = Vec::new();
    if let Some(image) = base.as_ref().filter(|image| image.size != [width, height]) {
        let [w, h] = image.size;
        scaled.resize(width * height, [0; 4]);
        resize(|y, row| {
            for (x, pixel) in row.iter_mut().enumerate() { *pixel = image.pixel(x, y); }
        }, image.size, [width, height], [0., 0., w as f32, h as f32], Kernel::Bilinear,
            |i, pixel| scaled[i] = pixel);
    }
    let mut row = vec![[255; 4]; width];
    let mut blend = false;
    let texture = encode_rows(output, name, "基础色", [width, height], png::ColorType::Rgba, |y, stream| {
        for (x, pixel) in row.iter_mut().enumerate() {
            let i = y * width + x;
            *pixel = if scaled.is_empty() {
                base.as_ref().map_or([255; 4], |image| image.pixel(x, y))
            } else { scaled[i] };
            if let Some(mask) = &mask {
                pixel[3] = (u16::from(pixel[3]) * u16::from(mask[i]) / 255) as u8;
            }
            blend |= pixel[3] < 255;
        }
        stream.write_all(row.as_flattened())
    })?;
    Ok((texture, blend))
}

fn write_metal_rough(
    output: &mut GlbBuilder, name: &str, metal: Option<Image>, rough: Option<Image>,
) -> Result<Value> {
    let size = packed_size(&metal, &rough).ok_or("缺少金属度或粗糙度贴图")?;
    let rough = rough.map(|image| gray_map(&image, size));
    let metal = metal.map(|image| gray_map(&image, size));
    let mut row = vec![[255; 3]; size[0]];
    encode_rows(output, name, "粗糙度和金属度", size, png::ColorType::Rgb, |y, stream| {
        for (x, pixel) in row.iter_mut().enumerate() {
            let i = y * size[0] + x;
            if let Some(values) = &rough { pixel[1] = values[i]; }
            if let Some(values) = &metal { pixel[2] = values[i]; }
        }
        stream.write_all(row.as_flattened())
    })
}

pub(crate) fn write_material<'a>(
    output: &mut GlbBuilder, name: &str, material: Option<&Material>, files: &'a Attachments,
    cache: &mut TextureCache<'a>, with_maps: bool,
) -> Result<Value> {
    let get = |key: &str| material.and_then(|value| value.get(key)).map(|(value, _)| value.as_str());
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
        let mut key = |channel: &str| map_key(material.and_then(|m| m.get(channel)), files, &mut cache.claims);
        let load = |id: &str| -> Result<Image> {
            let file = fs::read(&files[id])?;
            Image::decode(&file).map_err(|error| format!("MTL 贴图「{id}」：{error}").into())
        };
        let (base, alpha) = (key("map_Kd")?, key("map_d")?);
        if base.is_some() || alpha.is_some() {
            let (texture, transparent) = cached(&mut cache.base, (base, alpha), || {
                write_base(output, name, base.map(load).transpose()?, alpha.map(load).transpose()?)
            })?;
            blend |= transparent;
            pbr["baseColorTexture"] = texture;
        }
        if let Some(normal) = key("norm")? {
            result["normalTexture"] = cached(&mut cache.normal, normal, || {
                write_rgb_texture(output, name, "法线", &load(normal)?)
            })?;
        }
        let (metal, rough) = (key("map_Pm")?, key("map_Pr")?);
        if metal.is_some() || rough.is_some() {
            pbr["metallicRoughnessTexture"] = cached(&mut cache.metal_rough, (metal, rough), || {
                write_metal_rough(output, name, metal.map(load).transpose()?, rough.map(load).transpose()?)
            })?;
            if metal.is_some() && get("Pm").is_none() { pbr["metallicFactor"] = json!(1.); }
            if rough.is_some() && get("Pr").is_none() { pbr["roughnessFactor"] = json!(1.); }
        }
        if let Some(emission) = key("map_Ke")? {
            if get("Ke").is_none() { result["emissiveFactor"] = json!([1.,1.,1.]); }
            result["emissiveTexture"] = cached(&mut cache.emission, emission, || {
                write_rgb_texture(output, name, "自发光", &load(emission)?)
            })?;
        }
    }
    if blend { result["alphaMode"] = json!("BLEND"); }
    result["pbrMetallicRoughness"] = pbr;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flat_maps_can_alias_one_directory_but_not_two_distinct_maps() {
        let mut claims = HashMap::new();
        for name in ["map.png", "tex/map.png", "map.png", "tex/map.png"] {
            claim(&mut claims, "map.png", name.into()).unwrap();
        }
        assert!(claim(&mut claims, "map.png", "other/map.png".into()).is_err());
        let mut claims = HashMap::new();
        claim(&mut claims, "a/map.png", "a/map.png".into()).unwrap();
        assert!(claim(&mut claims, "a/map.png", "b/map.png".into()).is_err());
    }
}
