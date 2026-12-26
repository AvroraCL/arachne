//! Flatten only the delivered copy. Linear UV scaling also preserves triangles
//! that cross a tile boundary. glTF V decreases as UDIM row numbers increase.
use super::*;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub(super) struct Layout {
    tiles: Vec<Tile>,
}
impl Layout {
    pub(super) fn active(&self) -> bool {
        !self.tiles.is_empty()
    }
}
#[derive(Deserialize)]
struct Tile {
    number: usize,
    #[serde(flatten)]
    base: Binding,
    #[serde(default)]
    maps: HashMap<String, Binding>,
}
#[derive(Deserialize)]
struct Binding {
    asset: Option<String>,
    color: Option<String>,
}
impl Binding {
    fn read(&self, assets: Option<&AssetFiles>) -> Result<Option<Image>> {
        if let Some(id) = &self.asset {
            let path = assets.ok_or("缺少瓦片素材目录")?.mark(id)?;
            return Ok(Some(Image::decode(&checked(&path, id)?)?));
        }
        if let Some(hex) = &self.color {
            let v = hex
                .strip_prefix('#')
                .filter(|s| s.len() == 6)
                .ok_or("瓦片颜色无效")?;
            let [_, r, g, b] = u32::from_str_radix(v, 16)?.to_be_bytes();
            return Ok(Some(Image::from_rgba([1, 1], vec![[r, g, b, 255]])));
        }
        Ok(None)
    }
}
fn sample(image: &Image, x: usize, y: usize, side: usize) -> [u8; 4] {
    let [w, h] = image.size;
    image.pixel((2 * x + 1) * w / (2 * side), (2 * y + 1) * h / (2 * side))
}
fn bake(
    material: &mut Object,
    layout: &Layout,
    grid: [usize; 2],
    assets: Option<&AssetFiles>,
    textures: &mut Textures,
) -> Result<()> {
    let [cols, rows] = grid;
    let side = textures.side / cols.max(rows);
    let width = cols * side;
    let mut pbr: Object = field(material, "pbrMetallicRoughness")?.unwrap_or_default();
    for (key, channels) in [
        ("baseColorTexture", &["color", "alpha"][..]),
        ("metallicRoughnessTexture", &["metallic", "roughness"]),
        ("normalTexture", &["normal", "height"]),
        ("emissiveTexture", &["emission"]),
        ("occlusionTexture", &["ao"]),
    ] {
        let mut pages = HashMap::new();
        for tile in &layout.tiles {
            for &ch in channels {
                let binding = if ch == "color" {
                    Some(&tile.base)
                } else {
                    tile.maps.get(ch)
                };
                if let Some(b) = binding {
                    if let Some(img) = b.read(assets)? {
                        pages.insert((tile.number, ch), img);
                    }
                }
            }
        }
        let dst = if matches!(channels[0], "color" | "metallic") {
            &mut pbr
        } else {
            &mut *material
        };
        let info: Option<Object> = field(dst, key)?;
        if pages.is_empty() && info.is_none() {
            continue;
        }
        let original = info.as_ref().map(|v| textures.retained(v)).transpose()?;
        let mut factor = [1f32; 4];
        match channels[0] {
            "color" => {
                factor = field(dst, "baseColorFactor")?.unwrap_or(factor);
                dst.shift_remove("baseColorFactor");
            }
            "metallic" => {
                factor[1] = field(dst, "roughnessFactor")?.unwrap_or(1.);
                factor[2] = field(dst, "metallicFactor")?.unwrap_or(1.);
                dst.shift_remove("roughnessFactor");
                dst.shift_remove("metallicFactor");
            }
            "emission" => {
                factor[..3]
                    .copy_from_slice(&field::<[f32; 3]>(dst, "emissiveFactor")?.unwrap_or([0.; 3]));
                set(dst, "emissiveFactor", [1.; 3])?;
            }
            _ => {}
        }
        let alpha = channels[0] == "color";
        let color = alpha || channels[0] == "emission";
        let mut result = textures.png(key, [width, rows * side], alpha, |i| {
            let (x, y) = (i % width, i / width);
            let number = 1001 + x / side + 10 * (rows - 1 - y / side);
            let (x, y) = (x % side, y % side);
            let mut pixel = original.as_ref().map_or(
                if channels[0] == "normal" {
                    [128, 128, 255, 255]
                } else {
                    [255; 4]
                },
                |img| sample(img, x, y, side),
            );
            for k in 0..4 {
                if factor[k] != 1. {
                    pixel[k] = if color && k < 3 {
                        SRGB_QUANTIZATION.byte(SRGB_BYTES[pixel[k] as usize] * factor[k])
                    } else {
                        unit_byte(pixel[k] as f32 / 255. * factor[k])
                    };
                }
            }
            for &ch in channels {
                let Some(page) = pages.get(&(number, ch)) else {
                    continue;
                };
                let v = sample(page, x, y, side);
                match ch {
                    "alpha" => pixel[3] = v[0],
                    "metallic" => pixel[2] = v[0],
                    "roughness" => pixel[1] = v[0],
                    "height" => {
                        let mut n = [0, 1, 2].map(|k| pixel[k] as f32 / 127.5 - 1.);
                        for (k, (u, vv)) in [(x + 1, y), (x, y + 1)].into_iter().enumerate() {
                            n[k] -= (sample(page, u.min(side - 1), vv.min(side - 1), side)[0]
                                as f32
                                - v[0] as f32)
                                * side as f32
                                * 0.05
                                / 255.;
                        }
                        let d = n.iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-6);
                        for k in 0..3 {
                            pixel[k] = unit_byte(0.5 + 0.5 * n[k] / d)
                        }
                    }
                    _ => pixel[..3].copy_from_slice(&v[..3]),
                }
            }
            pixel
        })?;
        if let Some(info) = info {
            for k in ["scale", "strength"] {
                if let Some(v) = field::<Value>(&info, k)? {
                    result[k] = v;
                }
            }
        }
        set(dst, key, result)?;
        if alpha
            && pages.keys().any(|(_, c)| *c == "alpha")
            && field::<String>(material, "alphaMode")?.as_deref() != Some("MASK")
        {
            set(material, "alphaMode", "BLEND")?;
        }
    }
    set(material, "pbrMetallicRoughness", pbr)?;
    Ok(())
}

pub(super) fn apply(
    layouts: &HashMap<String, Layout>,
    assets: Option<&AssetFiles>,
    model: &RegisteredGlb<'_>,
    scene: &mut Object,
    meshes: &mut [Object],
    materials: &mut [Object],
    textures: &mut Textures,
) -> Result<()> {
    #[derive(Deserialize)]
    struct Node {
        mesh: Option<usize>,
    }
    let nodes: Vec<Node> = required(scene, "nodes")?;
    let mut accessors: Vec<Object> = required(scene, "accessors")?;
    for (slot, material) in materials.iter_mut().enumerate() {
        let name = field::<String>(material, "name")?.unwrap_or_default();
        let Some(layout) = layouts.get(&name).filter(|l| !l.tiles.is_empty()) else {
            continue;
        };
        if layout.tiles.len() > 100
            || layout
                .tiles
                .iter()
                .any(|t| !(1001..=1999).contains(&t.number))
        {
            return Err("UDIM 编号无效".into());
        }
        let mut grid = [1, 1];
        let mut parts = BTreeMap::new();
        for part in model
            .plan
            .primitives
            .iter()
            .filter(|p| p.material == slot as isize)
        {
            // Modeling may clone a mesh for one node. The original and all
            // edited instances sample the same material atlas and source UV.
            let mesh = nodes.get(part.node).and_then(|node| node.mesh).ok_or(INVALID)?;
            let targets = parts.entry(part.uv).or_insert_with(BTreeSet::new);
            let first = targets.is_empty();
            targets.insert((part.mesh, part.primitive));
            targets.insert((mesh, part.primitive));
            if !first {
                continue;
            }
            let uv = model.primitive(part)?.uv.ok_or("UDIM 网格缺少 UV")?;
            for i in 0..uv.shape.count {
                let [u, v] = uv.vector(i);
                if !(-1e-6..=10.000001).contains(&u) || !(-99.000001..=1.000001).contains(&v) {
                    return Err("UDIM 网格 UV 超出有效瓦片范围".into());
                }
                grid[0] = grid[0].max((u - 1e-6).ceil() as usize);
                grid[1] = grid[1].max((1. - v - 1e-6).ceil() as usize);
            }
        }
        if parts.is_empty() {
            continue;
        }
        bake(material, layout, grid, assets, textures)?;
        if grid == [1, 1] {
            continue;
        }
        for (id, targets) in parts {
            let uv = model.read(id as usize, "VEC2", 2)?;
            align(&mut textures.binary);
            let start = textures.binary.len();
            for i in 0..uv.shape.count {
                let [u, v] = uv.vector(i);
                for c in [u / grid[0] as f64, 1. - (1. - v) / grid[1] as f64] {
                    textures.binary.extend((c as f32).to_le_bytes());
                }
            }
            textures.views.push(object(
                json!({"buffer":0,"byteOffset":start,"byteLength":uv.shape.count*8,"target":34962}),
            )?);
            let mut accessor = accessor_metadata(&accessors[id as usize]);
            set(&mut accessor, "bufferView", textures.views.len() - 1)?;
            set(&mut accessor, "componentType", 5126)?;
            set(&mut accessor, "count", uv.shape.count)?;
            set(&mut accessor, "type", "VEC2")?;
            accessors.push(accessor);
            for (mesh, index) in targets {
                let m = meshes.get_mut(mesh).ok_or(INVALID)?;
                let mut primitives: Vec<Object> = required(m, "primitives")?;
                let part = primitives.get_mut(index).ok_or(INVALID)?;
                let mut attributes: Object = required(part, "attributes")?;
                set(&mut attributes, "TEXCOORD_0", accessors.len() - 1)?;
                set(part, "attributes", attributes)?;
                set(m, "primitives", primitives)?;
            }
        }
    }
    set(scene, "accessors", accessors)?;
    Ok(())
}
