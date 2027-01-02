use super::*;
use crate::{
    glb_registration::Hierarchy,
    mesh_vectors::{cross, difference, dot, unit},
    registered_glb::RegisteredGlb,
};
use std::io::Read;

const MAX_BYTES: u64 = 512 << 20;
pub(super) type Triangle = [[f32; 4]; 9];
pub(super) type Node = [[f32; 4]; 2];

fn load(input: impl Read) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    input.take(MAX_BYTES + 1).read_to_end(&mut data)?;
    if data.len() as u64 > MAX_BYTES {
        return Err("preview input exceeds 512 MiB".into());
    }
    Ok(data)
}

pub(super) fn archive_input(path: &Path) -> Result<Value> {
    if !path
        .extension()
        .is_some_and(|x| x.eq_ignore_ascii_case("arcd"))
    {
        return Ok(Value::Null);
    }
    let mut archive = zip::ZipArchive::new(std::fs::File::open(path)?)?;
    let manifest: Value =
        serde_json::from_reader(archive.by_name("editable/manifest.json")?.take(32 << 20))?;
    let paint = &manifest["paint"];
    // Registration previews only load the mesh and studio settings. The
    // render-job bridge supplies the decoded sky and sun for actual renders.
    let mut lighting = paint["renderLighting"].clone();
    if let Some(fields) = lighting.as_object_mut() {
        fields.remove("world");
    }
    Ok(
        json!({"lighting":lighting,"settings":{"camera":paint["renderCamera"]},"appearance":paint["renderAppearance"]}),
    )
}

pub(super) fn triangles(
    path: &Path,
    input: &Value,
    atlas: &mut atlas::Atlas,
) -> Result<(Vec<Triangle>, [[f64; 3]; 2])> {
    let file = std::fs::File::open(path)?;
    let data = if path
        .extension()
        .is_some_and(|x| x.eq_ignore_ascii_case("arcd"))
    {
        load(zip::ZipArchive::new(file)?.by_name("registration/model.glb")?)?
    } else {
        load(file)?
    };
    let model = RegisteredGlb::parse_geometry(&data)?;
    let metadata: Value = serde_json::from_slice(model.metadata)?;
    let embedded = input["deliveredAtlas"] == true;
    if embedded {
        let mut active = model
            .plan
            .primitives
            .iter()
            .map(|p| usize::try_from(p.material))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        active.sort_unstable();
        active.dedup();
        *atlas = atlas::Atlas::embedded(&metadata, model.binary, &active)
            .map_err(|e| format!("UDIM 需要默认渲染器: {e}"))?;
    }
    let hierarchy = Hierarchy::from_model(&model);
    let worlds = hierarchy.worlds()?;
    let mut tris = Vec::new();
    let mut bound = std::collections::HashSet::new();
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for part in &model.plan.primitives {
        let p = model.primitive(part)?;
        if p.triangle_count() + tris.len() > (128 << 20) / std::mem::size_of::<Triangle>() {
            return Err("model exceeds preview storage buffer".into());
        }
        let m = worlds[hierarchy.rows[&part.node]];
        let col = |i: usize| [m[0][i], m[1][i], m[2][i]];
        let [x, y, z] = [col(0), col(1), col(2)];
        let cof = [cross(y, z), cross(z, x), cross(x, y)];
        let mat = &metadata["materials"][part.material as usize];
        let pbr = &mat["pbrMetallicRoughness"];
        let name = mat["name"].as_str().unwrap_or_default();
        let mut color = [1f32; 4];
        let slot = if embedded {
            atlas.slots.get(&part.material.to_string())
        } else {
            atlas.slots.get(name)
        }
        .copied()
        .unwrap_or(0);
        atlas.check_material(mat, slot)?;
        color[3] = if embedded {
            -(slot as f32)
        } else {
            slot as f32
        };
        if slot != 0 {
            bound.insert(slot);
        }
        if p.uv.is_none() && atlas.has_maps(slot) {
            return Err("贴图材质缺少 UV".into());
        }
        let factors = &input["sourceMaterials"][name];
        let glass = &input["glassSurfaces"][name];
        let transmission = if glass.is_object() {
            glass["transmission"].as_f64().unwrap_or(1.)
        } else {
            factors["transmission"].as_f64().unwrap_or(0.)
        };
        let ior = glass["ior"]
            .as_f64()
            .or_else(|| factors["ior"].as_f64())
            .unwrap_or(1.5);
        if !(0.0..=1.0).contains(&transmission) || !(1.0..=4.0).contains(&ior) {
            return Err("玻璃参数无效".into());
        }
        let emissive = std::array::from_fn::<_, 3, _>(|i| {
            mat["emissiveFactor"][i].as_f64().unwrap_or(0.) as f32
        });
        for i in 0..3 {
            color[i] = pbr["baseColorFactor"][i].as_f64().unwrap_or(1.) as f32;
        }
        let mut metal = pbr["metallicFactor"].as_f64().unwrap_or(1.) as f32;
        let mut rough = pbr["roughnessFactor"].as_f64().unwrap_or(1.) as f32;
        if name != input["material"].as_str().unwrap_or_default() {
            if factors["color"].is_string() {
                color[..3].copy_from_slice(
                    &studio::color(&factors["color"], "#ffffff")?.map(|v| v as f32),
                );
            }
            if let Some(v) = factors["metallic"].as_f64() {
                metal = v as f32;
            }
            if let Some(v) = factors["roughness"].as_f64() {
                rough = v as f32;
            }
        }
        // Use the transformed local box for the same framing as the workbench.
        let mut min = [f64::INFINITY; 3];
        let mut max = [f64::NEG_INFINITY; 3];
        let transform = |v: [f64; 3]| {
            std::array::from_fn::<_, 3, _>(|i| m[i][3] + dot(v, [m[i][0], m[i][1], m[i][2]]))
        };
        for ids in p.triangles() {
            let points = ids.map(|id| {
                let v = p.positions.vector::<3>(id as usize);
                for k in 0..3 {
                    min[k] = min[k].min(v[k]);
                    max[k] = max[k].max(v[k]);
                }
                transform(v)
            });
            let face = unit(cross(
                difference(points[1], points[0]),
                difference(points[2], points[0]),
            ));
            let mut tri = [[0.; 4]; 9];
            for i in 0..3 {
                let n = p.normals.as_ref().map_or(face, |normals| {
                    let v = normals.vector::<3>(ids[i] as usize);
                    unit(std::array::from_fn(|j| {
                        dot(v, [cof[0][j], cof[1][j], cof[2][j]])
                    }))
                });
                if let Some(uv) = &p.uv {
                    let pair = uv.vector::<2>(ids[i] as usize);
                    tri[7 + i / 2][i % 2 * 2..i % 2 * 2 + 2]
                        .copy_from_slice(&pair.map(|v| v as f32));
                }
                tri[i] = [
                    points[i][0] as f32,
                    points[i][1] as f32,
                    points[i][2] as f32,
                    emissive[i],
                ];
                tri[i + 3] = [n[0] as f32, n[1] as f32, n[2] as f32, [metal, rough, 0.][i]];
            }
            tri[5][3] = transmission as f32;
            tri[8][3] = if transmission > 0. { ior as f32 } else { 0. };
            tri[6] = color;
            tris.push(tri);
        }
        for mask in 0..8 {
            let corner = transform(std::array::from_fn(|j| {
                if mask & (1 << j) == 0 {
                    min[j]
                } else {
                    max[j]
                }
            }));
            for j in 0..3 {
                lo[j] = lo[j].min(corner[j]);
                hi[j] = hi[j].max(corner[j]);
            }
        }
    }
    if bound.len() != atlas.slots.len() {
        return Err("模型中找不到冻结的涂装材质".into());
    }
    let size = difference(hi, lo);
    let radius = dot(size, size).sqrt() * 0.5;
    if !radius.is_finite() || radius <= 0. {
        return Err("empty or invalid scene".into());
    }
    for tri in &mut tris {
        for v in &mut tri[..3] {
            for i in 0..3 {
                v[i] = ((v[i] as f64 - (lo[i] + hi[i]) * 0.5) / radius) as f32;
            }
        }
        if !tri.iter().flatten().all(|v| v.is_finite()) {
            return Err("non-finite preview data".into());
        }
    }
    Ok((tris, [lo, hi]))
}
