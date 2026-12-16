use super::{HashMap, Rgba, Vehicle};
use serde::Serialize;
use wt_unpack::vehicle::Mesh;

pub(super) fn valid_alias(text: &str) -> bool {
    !text.is_empty()
        && text.chars().count() <= 40
        && text
            .chars()
            .all(|c| c.is_alphanumeric() || " _-()（）·".contains(c))
}

// Keep art labels verbatim only when the whole label describes surface art.
// Technical identifiers are not reliable human-readable names.
fn finish(token: &str) -> Option<&'static str> {
    Some(match token {
        "decal" | "decals" | "sticker" | "贴花" => "Decal",
        "glass" | "glazing" | "玻璃" => "Glass",
        "chrome" | "镀铬" => "Chrome",
        "rubber" | "橡胶" => "Rubber",
        "metal" | "metallic" | "金属" => "Metal",
        "fabric" | "cloth" | "织物" => "Fabric",
        "wood" | "木纹" => "Wood",
        "logo" | "emblem" | "insignia" | "徽标" => "Emblem",
        "text" | "lettering" | "label" | "文字" => "Lettering",
        "paint" | "painted" | "livery" | "涂装" => "Paint",
        "camo" | "camouflage" | "迷彩" => "Camo",
        "stripe" | "stripes" | "条纹" => "Stripe",
        "mark" | "marking" | "markings" | "标记" => "Marking",
        "plastic" | "塑料" => "Plastic",
        "leather" | "皮革" => "Leather",
        _ => return None,
    })
}

fn artwork(name: &str) -> Option<&'static str> {
    if name.len() > 80
        || name
            .chars()
            .any(|c| !c.is_alphanumeric() && !" _-.".contains(c))
    {
        return None;
    }
    let mut found = None;
    for token in name.to_lowercase().split(['_', '-', '.', ' ']) {
        if token.bytes().all(|v| v.is_ascii_digit())
            || matches!(
                token,
                "l" | "r"
                    | "left"
                    | "right"
                    | "red"
                    | "white"
                    | "black"
                    | "blue"
                    | "green"
                    | "yellow"
                    | "gold"
                    | "silver"
                    | "matte"
                    | "gloss"
                    | "dark"
                    | "light"
                    | "main"
                    | "layer"
                    | "a"
                    | "b"
                    | "c"
            )
        {
            continue;
        }
        found = Some(finish(token)?);
    }
    found
}

// UV bounding-box center in the primary texture, origin at its top left.
// Never clamp a multi-tile region to a misleading edge cell.
fn uv_cell(uvs: &[[f32; 2]]) -> Option<String> {
    let mut lo = [1.0_f32; 2];
    let mut hi = [0.0_f32; 2];
    for uv in uvs {
        for k in 0..2 {
            if !(0.0..=1.0).contains(&uv[k]) {
                return None;
            }
            lo[k] = lo[k].min(uv[k]);
            hi[k] = hi[k].max(uv[k]);
        }
    }
    if uvs.is_empty() || lo == hi {
        return None;
    }
    let cell = |k: usize| (((lo[k] + hi[k]) * 4.) as u8).min(7);
    Some(format!("{}{}", char::from(b'A' + cell(0)), cell(1) + 1))
}

#[derive(Serialize)]
pub(super) struct Label {
    pub title: String,
    original: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    artwork: Option<String>,
    surface: &'static str,
    cell: Option<String>,
    slot: usize,
    swatch: Option<String>,
}

pub(super) fn labels(
    v: &Vehicle,
    keys: &[[Option<&str>; 2]],
    aliases: &HashMap<usize, String>,
    titles: &crate::language::Titles,
) -> HashMap<usize, Label> {
    // Pick before slot reordering. Filtering unrelated groups must not rename a selection.
    let mut primary = HashMap::<usize, &Mesh>::new();
    for mesh in &v.meshes {
        let best = primary.entry(mesh.node).or_insert(mesh);
        if mesh.indices.len() > best.indices.len() {
            *best = mesh;
        }
    }
    let mut out = HashMap::new();
    for (id, m) in primary {
        let source = v.nodes.get(id).map(|n| n.name.trim()).unwrap_or_default();
        // Require a full cosmetic key. Shared suffixes and texture names are ambiguous.
        let key = titles
            .get_key_value(&source.to_ascii_lowercase())
            .map(|(k, _)| k.clone());
        let art = artwork(source);
        let original = art.map(|_| source.to_owned());
        let texture = keys[m.material][0];
        // Shader names describe rendering techniques shared by unrelated surfaces.
        let surface = art
            .or_else(|| {
                texture.and_then(|s| {
                    s.to_ascii_lowercase()
                        .split(['_', '-', '.'])
                        .find_map(finish)
                })
            })
            .unwrap_or(if texture.is_some() {
                "Texture"
            } else {
                "Material"
            });
        let cell = uv_cell(&m.uvs);
        let slot = m.material + 1;
        let title = aliases
            .get(&id)
            .or(original.as_ref())
            .cloned()
            .unwrap_or_else(|| {
                let mut name = format!("{surface}_M{slot:02}");
                if let Some(c) = &cell {
                    name.push_str(&format!("_UV{c}"));
                }
                name
            });
        out.insert(
            id,
            Label {
                title,
                original,
                artwork: key,
                surface,
                cell,
                slot,
                swatch: None,
            },
        );
    }
    out
}

// Sample up to 128 triangle centers while the base color is already decoded.
fn swatch(mesh: &Mesh, image: &Rgba) -> Option<String> {
    let mut total = [0u32; 3];
    let mut count = 0;
    let step = (mesh.indices.len() / 3).div_ceil(128).max(1);
    for face in mesh.indices.chunks_exact(3).step_by(step) {
        let coord = |axis: usize| {
            face.iter()
                .map(|&i| mesh.uvs[i as usize][axis])
                .sum::<f32>()
                / 3.
        };
        let (u, v) = (coord(0), coord(1));
        if !(0.0..1.).contains(&u) || !(0.0..1.).contains(&v) {
            continue;
        }
        let x = (u * image.width as f32) as usize;
        let y = (v * image.height as f32) as usize;
        let start = (y * image.width as usize + x) * 4;
        let pixel = image.rgba.get(start..start + 3)?;
        for i in 0..3 {
            total[i] += pixel[i] as u32;
        }
        count += 1;
    }
    if count == 0 {
        return None;
    }
    let [r, g, b] = total.map(|sum| sum / count);
    Some(format!("#{r:02x}{g:02x}{b:02x}"))
}

pub(super) fn sample(
    labels: &mut HashMap<usize, Label>,
    v: &Vehicle,
    keys: &[[Option<&str>; 2]],
    order: &[usize],
    key: &str,
    image: &Rgba,
) {
    for m in &v.meshes {
        let slot = order[m.material];
        if keys[slot][0] != Some(key) {
            continue;
        }
        let label = labels.get_mut(&m.node).unwrap();
        if label.slot == slot + 1 {
            label.swatch = swatch(m, image);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn samples_only_the_used_uv_region() {
        let mesh = Mesh {
            uvs: vec![[0.8, 0.5]; 3],
            indices: vec![0, 1, 2],
            ..Default::default()
        };
        let image = Rgba {
            width: 2,
            height: 1,
            rgba: vec![1, 2, 3, 255, 150, 70, 40, 255],
        };
        assert_eq!(swatch(&mesh, &image).as_deref(), Some("#964628"));
    }
    #[test]
    fn art_labels_and_aliases() {
        assert_eq!(artwork("Red_Stripe.002"), Some("Stripe"));
        assert_eq!(artwork("贴花_02"), Some("Decal"));
        assert_eq!(artwork("node_42"), None);
        assert_eq!(artwork("001"), None);
        assert!(valid_alias("白色条纹 02"));
        assert!(!valid_alias("../test"));
        assert!(!valid_alias(&"甲".repeat(41)));
    }
    #[test]
    fn uv_regions() {
        assert_eq!(uv_cell(&[[0., 0.], [0.1, 0.1]]).as_deref(), Some("A1"));
        assert_eq!(uv_cell(&[[0.9, 0.9], [1., 1.]]).as_deref(), Some("H8"));
        assert!(uv_cell(&[[1.1, 0.], [0.5, 1.]]).is_none());
        assert!(uv_cell(&[[0., 0.]; 3]).is_none());
    }
}
