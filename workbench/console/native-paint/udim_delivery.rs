//! Flatten only the delivered copy. Linear UV scaling also preserves triangles
//! that cross a tile boundary. glTF V decreases as UDIM row numbers increase.
use super::*;
use serde_json::Value;
use std::collections::BTreeMap;
#[path = "udim_delivery/compact.rs"]
mod compact;
#[path = "udim_delivery/emission.rs"]
mod emission;
#[path = "udim_delivery/grid.rs"]
mod grid;
#[path = "udim_delivery/islands.rs"]
mod islands;
#[path = "udim_delivery/reduce.rs"]
mod reduce;
use grid::Grid;

/// Report the actual atlas handed to the encoder, not a projected size
/// derived from the number of user overrides.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Atlas {
    material: String,
    grid: [usize; 2],
    tile_size: usize,
    folded: bool,
}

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
    fn active(&self) -> bool {
        self.asset.is_some() || self.color.is_some()
    }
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
    if [w, h] == [side; 2] {
        return image.pixel(x, y);
    }
    image.pixel((2 * x + 1) * w / (2 * side), (2 * y + 1) * h / (2 * side))
}
// Iterate channels before tiles. Every variant starts with the same
// material, so retain and reduce the original at most once per channel,
// then release it before decoding the next map (including at 8K).
fn bake(
    materials: &mut [Object],
    layout: &Layout,
    grids: &[Grid],
    tile_limit: Option<usize>,
    assets: Option<&AssetFiles>,
    textures: &mut Textures,
) -> Result<bool> {
    debug_assert_eq!(grids.len(), materials.len());
    let mut wrote_map = false;
    let mut pbrs = materials
        .iter()
        .map(|m| field::<Object>(m, "pbrMetallicRoughness").map(Option::unwrap_or_default))
        .collect::<Result<Vec<_>>>()?;
    for (key, channels) in [
        ("baseColorTexture", &["color", "alpha"][..]),
        ("metallicRoughnessTexture", &["metallic", "roughness"]),
        ("normalTexture", &["normal", "height"]),
        ("emissiveTexture", &["emission"]),
        ("occlusionTexture", &["ao"]),
    ] {
        let mut channel = Channel {
            key,
            channels,
            original: None,
            revealed: None,
            tile_limit,
        };
        for ((material, pbr), grid) in materials.iter_mut().zip(&mut pbrs).zip(grids) {
            wrote_map |= channel.write(material, pbr, layout, grid, assets, textures)?;
        }
    }
    for (material, pbr) in materials.iter_mut().zip(pbrs) {
        set(material, "pbrMetallicRoughness", pbr)?;
    }
    Ok(wrote_map)
}

type Cell = Vec<(&'static str, Image)>;

struct Channel {
    key: &'static str,
    channels: &'static [&'static str],
    original: Option<Image>,
    revealed: Option<Image>,
    tile_limit: Option<usize>,
}

// Only TEXCOORD_0 is remapped into the atlas. A texture on a different UV
// set can retain its original sampler, transform and bytes if no page targets
// its channels. A transform's own coordinate selector takes precedence.
fn uses_secondary_uv(info: &Object) -> Result<bool> {
    let extensions = field::<Object>(info, "extensions")?.unwrap_or_default();
    if let Some(transform) = field::<Object>(&extensions, "KHR_texture_transform")? {
        if let Some(uv) = field::<usize>(&transform, "texCoord")? {
            return Ok(uv != 0);
        }
    }
    Ok(field::<usize>(info, "texCoord")?.unwrap_or(0) != 0)
}

impl Channel {
    fn write(
        &mut self,
        material: &mut Object,
        pbr: &mut Object,
        layout: &Layout,
        grid: &Grid,
        assets: Option<&AssetFiles>,
        textures: &mut Textures,
    ) -> Result<bool> {
        let (key, channels, tile_limit) = (self.key, self.channels, self.tile_limit);
        let [cols, rows] = grid.size();
        let max_side = tile_limit.unwrap_or(textures.side / cols.max(rows));
        let mut pages = HashMap::new();
        for tile in layout.tiles.iter().filter(|t| grid.contains(t.number)) {
            for &ch in channels {
                let binding = if ch == "color" {
                    Some(&tile.base)
                } else {
                    tile.maps.get(ch)
                };
                if let Some(b) = binding.filter(|b| b.active()) {
                    pages.insert((tile.number, ch), b);
                }
            }
        }
        // In OPAQUE materials neither baseColorFactor.a nor the texture's
        // fourth byte is coverage. An independent opacity page can switch the
        // entire output atlas to BLEND. Never revive those unused bytes elsewhere.
        let opaque = channels[0] == "color"
            && field::<String>(material, "alphaMode")?
                .as_deref()
                .unwrap_or("OPAQUE")
                == "OPAQUE";
        let dst = if matches!(channels[0], "color" | "metallic") {
            pbr
        } else {
            &mut *material
        };
        let info: Option<Object> = field(dst, key)?;
        if pages.is_empty() {
            let Some(input) = &info else { return Ok(false) };
            if tile_limit.is_some() || uses_secondary_uv(input)? {
                return Ok(false);
            }
        }
        if self.original.is_none() {
            if let Some(input) = &info {
                let source = textures.retained(input)?;
                let coverage = channels[0] == "color" && !opaque;
                // The source is decoded once, before any variant gets its
                // new coverage. Check every split tile, not just the first.
                let reveal = coverage
                    && layout.tiles.iter().any(|t| {
                        !t.base.active() && t.maps.get("alpha").is_some_and(Binding::active)
                    });
                self.original = Some(if reveal {
                    let mixed = tile_limit.is_none()
                        && (0..rows).any(|row| {
                            (0..cols).any(|col| {
                                let n = grid.number(col, row);
                                !pages.contains_key(&(n, "alpha"))
                                    && !pages.contains_key(&(n, "color"))
                            })
                        });
                    let (base, rgb) = reduce::masked(source, max_side, mixed);
                    self.revealed = rgb;
                    base
                } else {
                    reduce::fit(source, max_side, channels[0], coverage)
                });
            }
        }
        let original = &self.original;
        // The encoder visits each row of tiles exactly once, top to bottom.
        // Release the previous band before decoding the next one.
        let load = |row| -> Result<Vec<Cell>> {
            (0..cols)
                .map(|col| {
                    let number = grid.number(col, row);
                    let mut cell = Vec::new();
                    for &ch in channels {
                        if let Some(b) = pages.get(&(number, ch)) {
                            if let Some(img) = b.read(assets)? {
                                // Binding alpha is separate from the color PNG's alpha.
                                cell.push((ch, reduce::fit(img, max_side, ch, false)));
                            }
                        }
                    }
                    Ok(cell)
                })
                .collect()
        };
        let mut cells = load(0)?;
        // A tile in the render copy can keep its own native channel resolution.
        // In particular a constant on its own only needs one texel.
        let side = match tile_limit {
            None => max_side,
            Some(limit) => cells
                .iter()
                .flatten()
                .map(|(_, page)| page)
                .chain(original.iter())
                .flat_map(|img| img.size)
                .max()
                .unwrap_or(1)
                .min(limit),
        };
        let width = cols * side;
        let mut factor = [1f32; 4];
        let mut emission_lut = None;
        match channels[0] {
            "color" => {
                factor = field(dst, "baseColorFactor")?.unwrap_or(factor);
                if opaque {
                    factor[3] = 1.;
                }
                dst.shift_remove("baseColorFactor");
            }
            "metallic" => {
                factor[1] = field(dst, "roughnessFactor")?.unwrap_or(1.);
                factor[2] = field(dst, "metallicFactor")?.unwrap_or(1.);
                dst.shift_remove("roughnessFactor");
                dst.shift_remove("metallicFactor");
            }
            "emission" => {
                emission_lut = emission::prepare(
                    dst,
                    &mut factor,
                    !pages.is_empty(),
                    pages.len() < cols * rows,
                )?;
            }
            _ => {}
        }
        // A local AO or normal replaces the shared value. glTF applies its
        // multiplier to the whole texture, so bake it into fallback texels
        // before painting the override. Untouched variants keep their factor.
        let parameter = match channels[0] {
            "ao" if !pages.is_empty() => Some("strength"),
            "normal" if !pages.is_empty() => Some("scale"),
            _ => None,
        };
        let multiplier = match (parameter, &info) {
            (Some(key), Some(map)) => field::<f64>(map, key)?.unwrap_or(1.),
            _ => 1.,
        };
        let alpha = channels[0] == "color";
        let color = alpha || channels[0] == "emission";
        let texel = |base: Option<&Image>, cell: &Cell, x: usize, y: usize| -> Result<[u8; 4]> {
            let mut pixel = base.map_or(
                if channels[0] == "normal" {
                    [128, 128, 255, 255]
                } else {
                    [255; 4]
                },
                |img| sample(img, x, y, side),
            );
            if opaque {
                pixel[3] = 255;
            }
            for k in 0..4 {
                if factor[k] != 1. {
                    pixel[k] = if color && k < 3 {
                        SRGB_QUANTIZATION.byte(SRGB_BYTES[pixel[k] as usize] * factor[k])
                    } else {
                        unit_byte(pixel[k] as f32 / 255. * factor[k])
                    };
                }
            }
            if multiplier != 1. {
                if channels[0] == "ao" {
                    pixel[0] = unit_byte(1. + (pixel[0] as f32 / 255. - 1.) * multiplier as f32);
                } else if !cell.iter().any(|(ch, _)| *ch == "normal") {
                    let n = crate::glb_texture_maps::scaled_normal(pixel, multiplier)?;
                    pixel[..3].copy_from_slice(&n);
                }
            }
            for (ch, page) in cell {
                let v = sample(page, x, y, side);
                match (*ch, emission_lut.as_ref()) {
                    ("emission", Some(tables)) => {
                        for k in 0..3 {
                            pixel[k] = tables[k][v[k] as usize];
                        }
                    }
                    ("alpha", _) => pixel[3] = v[0],
                    ("metallic", _) => pixel[2] = v[0],
                    ("roughness", _) => pixel[1] = v[0],
                    ("height", _) => {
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
            Ok(pixel)
        };
        let channels_out = if alpha { 4 } else { 3 };
        let mut repeat = false;
        let mut result = textures.png_rows(key, [width, rows * side], alpha, |line, row| {
            let y = line % side;
            if y == 0 {
                if line != 0 {
                    cells.clear();
                    cells =
                        load(line / side).map_err(|err| std::io::Error::other(err.to_string()))?;
                }
                repeat = original.as_ref().is_none_or(|img| img.size[1] == 1)
                    && cells.iter().flatten().all(|(_, img)| img.size[1] == 1);
            } else if repeat {
                return Ok(());
            }
            row.clear();
            for cell in &cells {
                if let [("color", page)] = cell.as_slice() {
                    if original.is_none()
                        && factor[3] == 1.
                        && page.size == [side; 2]
                        && page.color_type() == png::ColorType::Rgba
                    {
                        let off = row.len();
                        row.extend_from_slice(page.direct_row(y).unwrap());
                        for a in row[off + 3..].iter_mut().step_by(4) {
                            *a = 255;
                        }
                        continue;
                    }
                }
                let base = if let (Some(rgb), [("alpha", _)]) = (&self.revealed, cell.as_slice()) {
                    Some(rgb)
                } else {
                    original.as_ref()
                };
                for x in 0..side {
                    let p = texel(base, cell, x, y)
                        .map_err(|e| std::io::Error::other(e.to_string()))?;
                    row.extend_from_slice(&p[..channels_out]);
                }
            }
            Ok(())
        })?;
        if let Some(info) = info {
            for k in ["scale", "strength"] {
                if parameter == Some(k) {
                    continue;
                }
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
        Ok(true)
    }
}

// Route original primitives and any per-instance modeling copies through
// the chosen layer before splitting into tile variants. Overriding after
// packing would sample the wrong tile whenever two materials share a UV.
pub(super) fn override_slot(
    model: &mut RegisteredGlb<'_>,
    meshes: &mut [Object],
    slot: usize,
) -> Result<()> {
    for binding in &mut model.plan.primitives {
        if binding.uv < 0 {
            return Err(format!(
                "视图层 UDIM 覆盖需要 UV，节点 {} 的图元 {} 缺少 UV",
                binding.node, binding.primitive
            )
            .into());
        }
        binding.material = slot as isize;
    }
    for mesh in meshes {
        let mut primitives: Vec<Object> = required(mesh, "primitives")?;
        for part in &mut primitives {
            set(part, "material", slot)?;
        }
        set(mesh, "primitives", primitives)?;
    }
    Ok(())
}

pub(super) fn apply(
    layouts: &HashMap<String, Layout>,
    render_tiles: bool,
    assets: Option<&AssetFiles>,
    model: &RegisteredGlb<'_>,
    scene: &mut Object,
    meshes: &mut [Object],
    materials: &mut Vec<Object>,
    textures: &mut Textures,
) -> Result<Vec<Atlas>> {
    let mut atlases = Vec::new();
    #[derive(Deserialize)]
    struct Node {
        mesh: Option<usize>,
    }
    let nodes: Vec<Node> = required(scene, "nodes")?;
    let mut accessors: Vec<Object> = required(scene, "accessors")?;
    let first_uv = accessors.len();
    for slot in 0..materials.len() {
        let name = field::<String>(&materials[slot], "name")?.unwrap_or_default();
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
        let mut grid = Grid::default();
        let mut parts = BTreeMap::new();
        let mut locations = BTreeMap::new();
        for part in model
            .plan
            .primitives
            .iter()
            .filter(|p| p.material == slot as isize)
        {
            // Modeling may clone a mesh for one node. The original and all
            // edited instances sample the same material atlas and source UV.
            let mesh = nodes
                .get(part.node)
                .and_then(|node| node.mesh)
                .ok_or(INVALID)?;
            let targets = parts.entry(part.uv).or_insert_with(BTreeSet::new);
            let first = targets.is_empty();
            targets.insert((part.mesh, part.primitive));
            targets.insert((mesh, part.primitive));
            if !first {
                continue;
            }
            let uv = model.primitive(part)?.uv.ok_or("UDIM 网格缺少 UV")?;
            let tile = grid.include((0..uv.shape.count).map(|i| uv.vector(i)))?;
            locations.insert(part.uv, tile);
        }
        if parts.is_empty() {
            continue;
        }
        if grid.touches_final_corner() {
            islands::check_terminal_corner(model, slot)?;
        }
        // Never split a triangle or change the primitives in a user export.
        // The temporary path tracer input can share one material per used tile.
        let mut variants = BTreeMap::new();
        let mut owners = BTreeMap::new();
        if render_tiles && locations.values().all(Option::is_some) {
            let used: BTreeSet<_> = locations.values().copied().flatten().collect();
            // Bound decoded channels to two full sheets per material regardless
            // of tile count. The GPU planner can reduce this further on upload.
            let limit = (2 * textures.side.pow(2) / used.len())
                .isqrt()
                .min(textures.side);
            let mut outputs = vec![materials[slot].clone(); used.len()];
            let grids: Vec<_> = used.iter().copied().map(Grid::tile).collect();
            bake(&mut outputs, layout, &grids, Some(limit), assets, textures)?;
            for ((tile, local), variant) in used.into_iter().zip(grids).zip(outputs) {
                let index = if variants.is_empty() {
                    materials[slot] = variant;
                    slot
                } else {
                    materials.push(variant);
                    materials.len() - 1
                };
                variants.insert(tile, (index, local));
            }
        } else {
            // Preserve authored overrides on the delivery copy even when
            // no visible primitive samples them (e.g. a repainted instance).
            for tile in &layout.tiles {
                grid.retain_tile(tile.number);
            }
            owners = islands::fold(model, slot, &locations, layout, &mut grid)?;
            if bake(
                std::slice::from_mut(&mut materials[slot]),
                layout,
                std::slice::from_ref(&grid),
                None,
                assets,
                textures,
            )? {
                let [w, h] = grid.size();
                atlases.push(Atlas {
                    material: name,
                    grid: [w, h],
                    tile_size: textures.side / w.max(h),
                    folded: grid.folded(),
                });
            }
            if grid.identity() {
                continue;
            }
        }
        for (id, targets) in parts {
            let tile = locations[&id];
            let (index, grid) = tile
                .and_then(|t| variants.get(&t))
                .map_or((slot, &grid), |(index, local)| (*index, local));
            if grid.identity() && index == slot {
                continue;
            }
            let uv = model.read(id as usize, "VEC2", 2)?;
            let per_vertex = owners.get(&id);
            align(&mut textures.binary);
            let start = textures.binary.len();
            for i in 0..uv.shape.count {
                let owner = tile.or_else(|| per_vertex.map(|tiles| usize::from(tiles[i])));
                for c in grid.place(uv.vector(i), owner)? {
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
            for (mesh, primitive) in targets {
                let m = meshes.get_mut(mesh).ok_or(INVALID)?;
                let mut primitives: Vec<Object> = required(m, "primitives")?;
                let part = primitives.get_mut(primitive).ok_or(INVALID)?;
                if index != slot {
                    set(part, "material", index)?;
                }
                let mut attributes: Object = required(part, "attributes")?;
                set(&mut attributes, "TEXCOORD_0", accessors.len() - 1)?;
                set(part, "attributes", attributes)?;
                set(m, "primitives", primitives)?;
            }
        }
    }
    compact::finish(textures, materials, &mut accessors[first_uv..])?;
    set(scene, "accessors", accessors)?;
    Ok(atlases)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Textures {
        Textures {
            side: 4,
            generated: HashMap::new(),
            binary: Vec::new(),
            views: Vec::new(),
            images: Vec::new(),
            textures: Vec::new(),
        }
    }

    #[test]
    fn keep_unedited_secondary_maps_but_guard_mixed_uv_replacements() -> Result<()> {
        let mut textures = fixture();
        let mut grid = Grid::tile(1001);
        grid.retain_tile(1002);
        let color = json!({"number":1002,"color":"#00ffff"});
        let ao = json!({"number":1002,"maps":{"ao":{"color":"#808080"}}});
        for (base_uv, override_uv, independent) in
            [(1, None, true), (0, Some(1), true), (1, Some(0), false)]
        {
            let mut info = textures.png("ao", [1, 1], false, |_| [73, 0, 0, 255])?;
            info["texCoord"] = json!(base_uv);
            if let Some(uv) = override_uv {
                info["extensions"] =
                    json!({"KHR_texture_transform":{"texCoord":uv,"rotation":0.3}});
            }
            for tile in [&color, &ao] {
                let mut variants = [object(json!({"occlusionTexture":info}))?];
                let layout = serde_json::from_value(json!({"tiles":[tile]}))?;
                let result = bake(
                    &mut variants,
                    &layout,
                    std::slice::from_ref(&grid),
                    None,
                    None,
                    &mut textures,
                );
                if independent && tile == &color {
                    assert!(result?);
                    let retained: Value = required(&variants[0], "occlusionTexture")?;
                    assert_eq!(retained, info);
                } else {
                    assert!(result.unwrap_err().to_string().contains("TEXCOORD_0"));
                }
            }
        }
        Ok(())
    }

    #[test]
    fn ambient_strength_only_applies_to_unpainted_udim_cells() -> Result<()> {
        let mut textures = fixture();
        let mut ao = textures.png("ao", [1, 1], false, |_| [0, 12, 37, 255])?;
        let mut grid = Grid::tile(1001);
        grid.retain_tile(1002);
        let layout: Layout = serde_json::from_value(json!({"tiles":[
            {"number":1002,"maps":{"ao":{"color":"#404040"}}}
        ]}))?;
        for (strength, expected) in [(0., 255), (0.5, 128), (1., 0)] {
            ao["strength"] = json!(strength);
            let mut variants = [object(json!({"occlusionTexture":ao}))?];
            bake(
                &mut variants,
                &layout,
                std::slice::from_ref(&grid),
                None,
                None,
                &mut textures,
            )?;
            let info: Object = required(&variants[0], "occlusionTexture")?;
            assert!(!info.contains_key("strength"));
            let packed = textures.retained(&info)?;
            assert_eq!(packed.pixel(0, 0)[0], expected);
            assert_eq!(packed.pixel(2, 0)[0], 64);
        }
        Ok(())
    }

    #[test]
    fn normal_scale_never_flattens_authored_udim_normals() -> Result<()> {
        let mut textures = fixture();
        let sample = [213, 128, 224, 255];
        let mut normal = textures.png("normal", [1, 1], false, |_| sample)?;
        let mut grid = Grid::tile(1001);
        grid.retain_tile(1002);
        let layout: Layout = serde_json::from_value(json!({"tiles":[
            {"number":1002,"maps":{"normal":{"color":"#d580e0"}}}
        ]}))?;
        for scale in [0., -0.5, 1.] {
            normal["scale"] = json!(scale);
            let mut variants = [object(json!({"normalTexture":normal}))?];
            bake(
                &mut variants,
                &layout,
                std::slice::from_ref(&grid),
                None,
                None,
                &mut textures,
            )?;
            let info: Object = required(&variants[0], "normalTexture")?;
            assert!(!info.contains_key("scale"));
            let packed = textures.retained(&info)?;
            assert_eq!(packed.pixel(2, 0), sample);
            let expected = if scale == 1. {
                [213, 128, 224]
            } else {
                crate::glb_texture_maps::scaled_normal(sample, scale)?
            };
            assert_eq!(packed.pixel(0, 0)[..3], expected);
        }
        Ok(())
    }

    #[test]
    fn opacity_page_does_not_unhide_unused_source_alpha_or_bias_rgb_filtering() -> Result<()> {
        let mut textures = fixture();
        let base = textures.png("base", [4, 4], true, |i| {
            if i % 2 == 0 {
                [255, 0, 0, 0]
            } else {
                [0, 0, 255, 255]
            }
        })?;
        let mut grid = Grid::tile(1001);
        grid.retain_tile(1002);
        let layout = serde_json::from_value(json!({"tiles":[
            {"number":1002,"maps":{"alpha":{"color":"#333333"}}}
        ]}))?;
        for (mode, expected) in [
            (None, [188, 0, 188, 255]),
            (Some("OPAQUE"), [188, 0, 188, 255]),
            (Some("MASK"), [0, 0, 255, 32]),
            (Some("BLEND"), [0, 0, 255, 32]),
        ] {
            let mut material = object(json!({"pbrMetallicRoughness":{
                "baseColorTexture":base,"baseColorFactor":[1,1,1,0.25]
            }}))?;
            if let Some(mode) = mode {
                set(&mut material, "alphaMode", mode)?;
            }
            bake(
                std::slice::from_mut(&mut material),
                &layout,
                std::slice::from_ref(&grid),
                None,
                None,
                &mut textures,
            )?;
            let pbr = required(&material, "pbrMetallicRoughness")?;
            let color = textures.retained(&required(&pbr, "baseColorTexture")?)?;
            assert_eq!(color.pixel(0, 0), expected);
            assert_eq!(color.pixel(2, 0), [188, 0, 188, 51]);
        }
        Ok(())
    }

    #[test]
    fn split_color_and_opacity_edits_share_one_straight_source_in_either_order() -> Result<()> {
        let mut textures = fixture();
        let base = textures.png("base", [4, 4], true, |i| {
            if i % 2 == 0 {
                [255, 0, 0, 0]
            } else {
                [0, 0, 255, 255]
            }
        })?;
        let layout = serde_json::from_value(json!({"tiles":[
            {"number":1001,"color":"#00ff00"},
            {"number":1002,"maps":{"alpha":{"color":"#333333"}}}
        ]}))?;
        for tiles in [[1001, 1002], [1002, 1001]] {
            let mut materials = vec![
                object(json!({"alphaMode":"MASK","pbrMetallicRoughness":{
                    "baseColorTexture":base,"baseColorFactor":[1,1,1,0.25]
                }}))?;
                2
            ];
            bake(
                &mut materials,
                &layout,
                &tiles.map(Grid::tile),
                Some(2),
                None,
                &mut textures,
            )?;
            for (material, tile) in materials.iter().zip(tiles) {
                let pbr = required(material, "pbrMetallicRoughness")?;
                let color = textures.retained(&required(&pbr, "baseColorTexture")?)?;
                assert_eq!(
                    color.pixel(0, 0),
                    if tile == 1001 {
                        [0, 255, 0, 32]
                    } else {
                        [188, 0, 188, 51]
                    }
                );
            }
        }
        Ok(())
    }

    #[test]
    fn tile_variants_share_the_original_but_never_each_others_overrides() -> Result<()> {
        let mut textures = fixture();
        let base = textures.png("base", [4, 4], true, |i| [4, 5, 6, 100 + i as u8])?;
        let mr = textures.png("mr", [4, 4], false, |_| [10, 33, 66, 255])?;
        let source = object(json!({
            "alphaMode":"MASK",
            "pbrMetallicRoughness":{"baseColorTexture":base,"metallicRoughnessTexture":mr}
        }))?;
        let layout: Layout = serde_json::from_value(json!({"tiles":[
            {"number":1002,"color":"#ff0000","maps":{"metallic":{"color":"#112233"}}},
            {"number":1003,"maps":{"alpha":{"color":"#222222"},"roughness":{"color":"#443322"}}}
        ]}))?;
        let mut variants = vec![source.clone(); 3];
        let grids = [1001, 1002, 1003].map(Grid::tile);
        assert!(bake(
            &mut variants,
            &layout,
            &grids,
            Some(4),
            None,
            &mut textures
        )?);
        assert_eq!(
            serde_json::to_value(&variants[0])?,
            serde_json::to_value(source)?
        );
        for (i, variant) in variants.iter().enumerate() {
            let pbr: Object = required(variant, "pbrMetallicRoughness")?;
            let color = textures.retained(&required(&pbr, "baseColorTexture")?)?;
            let data = textures.retained(&required(&pbr, "metallicRoughnessTexture")?)?;
            assert_eq!(
                color.pixel(2, 1),
                [[4, 5, 6, 106], [255, 0, 0, 106], [4, 5, 6, 34]][i]
            );
            assert_eq!(
                data.pixel(2, 1),
                [[10, 33, 66, 255], [10, 33, 17, 255], [10, 68, 66, 255]][i]
            );
            assert_eq!(required::<String>(variant, "alphaMode")?, "MASK");
        }
        Ok(())
    }
}
