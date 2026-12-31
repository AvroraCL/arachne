//! Offline MMD import. The parser and Bullet run in a child process.
//! Only host-staged filenames can be opened. PMX texture strings are metadata.
mod bake;
mod material;
mod names;
use arachne_paint::new_output::write_new;
use glam::Vec3;
use mmd_anim::format::{self, PmxParsedModel};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, path::Path};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SCALE: f32 = 0.08;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Options {
    physics: bool,
    frames: Option<usize>,
}

fn glb([x, y, z]: [f32; 3]) -> [f32; 3] {
    [x * SCALE, y * SCALE, -z * SCALE]
}
fn up([x, y, z]: [f32; 3]) -> [f32; 3] {
    [x * SCALE, z * SCALE, y * SCALE]
}
fn label(text: &str, id: usize) -> String {
    let s: String = text
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    if s.is_empty() {
        format!("MMD-{}", id + 1)
    } else {
        s
    }
}

fn check_samples(values: &[f32], field: &'static str) -> Result<()> {
    if values.iter().all(|v| v.is_finite()) {
        Ok(())
    } else {
        Err(format!("PMX {field}含有无效数值").into())
    }
}

// Keep f32 buffers until serialization. Widen only while writing to preserve
// the exact numeric JSON representation previously produced by json!().
fn samples<S: Serializer>(values: &[f32], serializer: S) -> std::result::Result<S::Ok, S::Error> {
    serializer.collect_seq(values.iter().copied().map(f64::from))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Part {
    color: [f64; 4],
    double_sided: bool,
    #[serde(serialize_with = "samples")]
    factors: Vec<f32>,
    indices: Vec<u32>,
    look: Value,
    name: String,
    #[serde(serialize_with = "samples")]
    normals: Vec<f32>,
    #[serde(serialize_with = "samples")]
    positions: Vec<f32>,
    texture: String,
    #[serde(serialize_with = "samples")]
    uv: Vec<f32>,
}

// Vertices are visited in final index order. All slots for a given
// (bone, vertex) arrive together, including repeated BDEF4 influences.
#[derive(Clone, Default)]
struct Weights(Vec<(usize, f32)>);

impl Weights {
    fn add(&mut self, vertex: usize, weight: f32) {
        if let Some((last, w)) = self.0.last_mut() {
            if *last == vertex {
                *w = (*w + weight).min(1.);
                return;
            }
        }
        self.0.push((vertex, weight.min(1.)));
    }

    fn into_json(self) -> Value {
        Value::Object(self.0.into_iter().map(|(v, w)| (v.to_string(), Value::from(w))).collect())
    }
}

struct Mesh {
    parts: Vec<Part>,
    bones: Vec<Value>,
    shapes: Vec<Value>,
    slots: Vec<usize>,
}

// The workbench numbers vertices consecutively across material primitives.
// Reindex each part once and scatter the same weights and morphs to seam copies.
fn mesh(model: &PmxParsedModel) -> Result<Mesh> {
    let g = &model.geometry;
    let source = &model.skeleton.bones;
    let n = g.positions.len() / 3;
    if n == 0
        || g.normals.len() != n * 3
        || g.uvs.len() != n * 2
        || g.skin_indices.len() != n * 4
        || g.skin_weights.len() != n * 4
        || source.is_empty()
        || source.len() > crate::capacity::BONES
        || g.indices.len() / 3 > crate::capacity::TRIANGLES
    {
        return Err("PMX 顶点或骨架无效，或超出工程容量".into());
    }
    let influences: Vec<_>=source.iter().map(|b|material::influence(&b.name)).collect();
    let mut copies = vec![usize::MAX; n];
    let mut previous = Vec::with_capacity(n);
    let mut weights = vec![Weights::default(); source.len()];
    let mut parts = vec![];
    let mut total = 0usize;
    let mut offset = 0;
    for group in &g.material_groups {
        if group.count == 0 {
            continue;
        }
        let mat = model
            .materials
            .get(group.material_index)
            .ok_or("PMX 材质索引无效")?;
        // serde_json represents non-finite numbers as null. Passing those
        // through typed arrays in the GLB writer silently produces zeroes.
        check_samples(&mat.diffuse, "材质颜色")?;
        check_samples(&mat.specular, "材质高光")?;
        check_samples(&[mat.specular_power], "材质高光强度")?;
        check_samples(&mat.edge_color, "描边颜色")?;
        if mat.flags.edge {
            check_samples(&[mat.edge_size], "描边宽度")?;
        }
        let mut factors=vec![];
        let (mut head,mut hair)=(0.,0.);
        let (mut positions, mut normals, mut uv, mut indices) = (vec![], vec![], vec![], vec![]);
        let faces = g
            .indices
            .get(
                group.start
                    ..group
                        .start
                        .checked_add(group.count)
                        .ok_or("PMX 面范围无效")?,
            )
            .ok_or("PMX 面索引无效")?;
        if faces.len() % 3 != 0 {
            return Err("PMX 三角形不完整".into());
        }
        indices.reserve_exact(faces.len());
        for tri in faces.chunks_exact(3) {
            for &raw in &[tri[0], tri[2], tri[1]] {
                let i = raw as usize;
                if i >= n {
                    return Err("PMX 顶点索引无效".into());
                }
                // Reuse the last copy within this part. A new material starts
                // a new chain link so vertex morphs still reach every seam.
                if copies[i] == usize::MAX || copies[i] < offset {
                    let vertex = previous.len();
                    previous.push(copies[i]);
                    copies[i] = vertex;
                    check_samples(&g.positions[i * 3..i * 3 + 3], "顶点坐标")?;
                    check_samples(&g.normals[i * 3..i * 3 + 3], "顶点法线")?;
                    check_samples(&g.uvs[i * 2..i * 2 + 2], "UV 坐标")?;
                    positions.extend(glb(g.positions[i * 3..i * 3 + 3].try_into()?));
                    let normal = &g.normals[i * 3..i * 3 + 3];
                    normals.extend([normal[0], normal[1], -normal[2]]);
                    uv.extend_from_slice(&g.uvs[i * 2..i * 2 + 2]);
                    let mut face=0.;
                    for j in i * 4..i * 4 + 4 {
                        let w = g.skin_weights[j];
                        if !w.is_finite() {
                            return Err("非有限骨骼权重".into());
                        }
                        if w <= 0. {
                            continue;
                        }
                        let bone = weights
                            .get_mut(g.skin_indices[j] as usize)
                            .ok_or("PMX 蒙皮引用无效")?;
                        let factors=influences[g.skin_indices[j] as usize];
                        face+=factors[0]*w;
                        hair+=factors[1]*w;
                        bone.add(vertex, w);
                        total += 1;
                        if total > crate::capacity::WEIGHTS {
                            return Err("PMX 权重超出工程容量".into());
                        }
                    }
                    head+=face;
                    let edge=g.edge_scale.get(i).copied().unwrap_or(1.);
                    if !edge.is_finite(){return Err("描边权重无效".into());}
                    factors.extend([edge.clamp(0.,8.),face.clamp(0.,1.)]);
                }
                indices.push(u32::try_from(copies[i] - offset)?);
            }
        }
        let count = (previous.len() - offset) as f32;
        offset = previous.len();
        let role=material::role(&format!("{} {} {}",mat.name,mat.english_name,mat.texture_path),mat.diffuse,head/count,hair/count);
        let look=json!({"role":role,"width":if mat.flags.edge{mat.edge_size.clamp(0.,8.)}else{0.},
            "ink":mat.edge_color.map(|x|x.clamp(0.,1.)),"sphere":mat.sphere_texture_path,"mode":mat.sphere_mode,
            "ramp":mat.toon_texture_path,"shared":mat.shared_toon_index,"specular":mat.specular,"power":mat.specular_power});
        parts.push(Part {
            color: mat.diffuse.map(|v| f64::from(v.clamp(0., 1.))),
            double_sided: mat.flags.double_sided,
            factors,
            indices,
            look,
            name: label(&mat.name, group.material_index),
            normals,
            positions,
            texture: mat.texture_path.clone(),
            uv,
        });
    }
    if parts.is_empty() {
        return Err("PMX 没有可用的面".into());
    }
    let mut bones = vec![];
    let mut done = vec![false; source.len()];
    while bones.len() < source.len() {
        let before = bones.len();
        for (i, b) in source.iter().enumerate() {
            if done[i] {
                continue;
            }
            let parent = if b.parent_index < 0 {
                String::new()
            } else {
                if !*done.get(b.parent_index as usize).ok_or("PMX 父级不存在")? {
                    continue;
                }
                format!("mmd-{}", b.parent_index)
            };
            let head = Vec3::from(up(b.position));
            let mut tail = source
                .get(b.tail_index as usize)
                .map(|t| Vec3::from(up(t.position)))
                .unwrap_or_else(|| head + Vec3::from(up(b.tail_position.unwrap_or([0., 1., 0.]))));
            if head.distance(tail) < 1e-6 {
                tail = head + Vec3::Z * SCALE
            }
            check_samples(&head.to_array(), "骨骼起点")?;
            check_samples(&tail.to_array(), "骨骼终点")?;
            let mut joint = json!({"id":format!("mmd-{i}"),"name":label(&b.name,i),"object":"MMD","parent":parent,
 "head":head.to_array(),"tail":tail.to_array(),"weight":0});
            joint["weights"] = std::mem::take(&mut weights[i]).into_json();
            bones.push(joint);
            done[i] = true;
        }
        if before == bones.len() {
            return Err("PMX 骨架存在循环".into());
        }
    }
    let mut shapes = vec![];
    let mut slots = vec![];
    for (i, m) in model.morphs.iter().enumerate() {
        let mut deltas = BTreeMap::new();
        for d in &m.vertex_offsets {
            check_samples(&d.position, "表情顶点偏移")?;
            let mut k = *copies
                .get(d.vertex_index as usize)
                .ok_or("PMX 表情顶点不存在")?;
            while k != usize::MAX {
                total += 1;
                if total > crate::capacity::WEIGHTS {
                    return Err("PMX 表情超出工程容量".into());
                }
                deltas.insert(k, glb(d.position));
                k = previous[k];
            }
        }
        if deltas.is_empty() {
            continue;
        }
        if slots.len() >= 256 {
            return Err("该模型超过 256 个可编辑顶点表情".into());
        }
        slots.push(i);
        shapes.push(json!({"id":format!("face-{i}"),"object":"MMD","name":label(&m.name,i),"deltas":deltas}));
    }
    Ok(Mesh { parts, bones, shapes, slots })
}

#[derive(Serialize)]
struct Clip {
    bones: Vec<Value>,
    end: usize,
    fps: u8,
    shapes: Vec<Value>,
    start: usize,
    tracks: Vec<bake::Track>,
}

pub fn run(dir: &Path) -> Result<()> {
    let options: Options = serde_json::from_reader(fs::File::open(dir.join("options.json"))?)?;
    let bytes = fs::read(dir.join("model.pmx"))?;
    let model = format::parse_pmx_model(&bytes)?;
    let Mesh { parts, bones, shapes, slots } = mesh(&model)?;
    let rig = format::import_pmx_runtime(&bytes)?;
    drop(bytes);
    let (tracks, end, mut report) = bake::sample(dir, &model, rig, &slots, &options)?;
    let clip = Clip { bones, end, fps: 30, shapes, start: 1, tracks };
    report["name"] = json!(label(&model.metadata.name, 0));
    report["head"] = json!(model.skeleton.bones.iter().position(|b|material::head(&b.name) || material::head(&b.english_name)).map(|i|format!("mmd-{i}")));
    report["vertices"] = json!(model.geometry.positions.len() / 3);
    report["approximateSkinning"] = json!(model
        .geometry
        .sdef
        .enabled
        .iter()
        .chain(&model.geometry.qdef.enabled)
        .any(|v| *v != 0.));
    report["unsupportedMorphs"] = json!(model
        .morphs
        .iter()
        .filter(|m| !m.material_offsets.is_empty() || !m.uv_offsets.is_empty())
        .count());
    drop(model);
    let packed = cfg!(target_endian = "little")
        && std::env::var_os("ARACHNE_MMD_MESH").as_deref() == Some("AMP1".as_ref());
    if packed {
        report["meshEncoding"] = json!("AMP1");
    }
    write_import(dir, &parts, &clip, packed)?;
    println!("{report}");
    Ok(())
}

// AMP1 uses a padded UTF-8 metadata block followed by tightly packed
// columns in the order declared by public/mesh-wire.mjs.
fn write_mesh(out: &mut impl std::io::Write, parts: &[Part]) -> Result<()> {
    let rows = parts.iter().map(|p| json!({
        "encoding":"mmd32", "color":p.color, "doubleSided":p.double_sided,
        "name":p.name, "look":p.look, "texture":p.texture,
        "positions":p.positions.len(), "normals":p.normals.len(), "uvs":p.uv.len(),
        "indices":p.indices.len(), "factors":p.factors.len()
    })).collect();
    let mut packet = json!({});
    packet["parts"] = Value::Array(rows);
    let mut header = serde_json::to_vec(&packet)?;
    out.write_all(b"AMP1")?;
    out.write_all(&u32::try_from(header.len())?.to_le_bytes())?;
    header.resize(header.len().next_multiple_of(4), 0);
    out.write_all(&header)?;
    for p in parts {
        out.write_all(bytemuck::cast_slice(&p.positions))?;
        out.write_all(bytemuck::cast_slice(&p.normals))?;
        out.write_all(bytemuck::cast_slice(&p.uv))?;
        out.write_all(bytemuck::cast_slice(&p.indices))?;
        out.write_all(bytemuck::cast_slice(&p.factors))?;
    }
    Ok(())
}

// A clip without its mesh (or vice versa) is not a usable import.
fn write_import(dir: &Path, mesh: &[Part], clip: &impl serde::Serialize, packed: bool) -> Result<()> {
    let path = dir.join(if packed { "mesh.amp" } else { "mesh.json" });
    write_new(&path, |out| {
        if packed {
            write_mesh(out, mesh)
        } else {
            Ok(serde_json::to_writer(out, mesh)?)
        }
    })?;
    if let Err(error) = write_new(&dir.join("clip.json"), |out| Ok(serde_json::to_writer(out, clip)?)) {
        let _ = fs::remove_file(path);
        return Err(error);
    }
    Ok(())
}

pub fn texture(dir: &Path, index: &str, ext: &str) -> Result<()> {
    let i = index.parse::<usize>()?;
    arachne_paint::convert_mmd_texture(
        &dir.join(format!("attachment-{i}")),
        &dir.join(format!("decoded-{i}.png")),
        ext,
    )
}

#[cfg(test)]
mod output_tests {
    use super::*;

    #[test]
    fn failed_texture_decode_can_retry_and_never_truncates_existing_files() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("arachne-mmd-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir)?;
        let input = dir.join("attachment-0");
        let output = dir.join("decoded-0.png");
        for (ext, format) in [("bmp", image::ImageFormat::Bmp), ("tga", image::ImageFormat::Tga)] {
            let mut data = std::io::Cursor::new(Vec::new());
            image::RgbImage::from_pixel(3, 2, image::Rgb([10, 17, 88])).write_to(&mut data, format)?;
            let bytes = data.into_inner();
            fs::write(&input, &bytes[..bytes.len() / 2])?;
            assert!(texture(&dir, "0", ext).is_err());
            assert!(!output.exists());
            fs::write(&input, bytes)?;
            texture(&dir, "0", ext)?;
            let saved = fs::read(&output)?;
            assert_eq!(image::load_from_memory(&saved)?.to_rgb8().into_raw(), [10, 17, 88].repeat(6));
            assert!(texture(&dir, "0", ext).is_err());
            assert_eq!(fs::read(&output)?, saved);
            fs::remove_file(&output)?;
        }
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    #[test]
    fn repeated_influences_merge_before_serialization() {
        let mut weights = Weights::default();
        for (i, w) in [(2, 0.2), (2, 0.3), (10, 0.7), (10, 0.6), (11, 1.1)] {
            weights.add(i, w);
        }
        assert_eq!(weights.into_json(), json!({"2":0.5,"10":1.0,"11":1.0}));
    }

    #[test]
    fn failure_on_second_output_rolls_back_only_the_new_mesh() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("arachne-mmd-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir)?;
        let clip = dir.join("clip.json");
        fs::write(&clip, b"keep")?;
        assert!(write_import(&dir, &[], &[2], false).is_err());
        assert!(!dir.join("mesh.json").exists());
        assert!(write_import(&dir, &[], &[2], true).is_err());
        assert!(!dir.join("mesh.amp").exists());
        assert_eq!(fs::read(&clip)?, b"keep");
        fs::remove_file(&clip)?;
        write_import(&dir, &[], &[2], false)?;
        assert_eq!(fs::read(&clip)?, b"[2]");
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
