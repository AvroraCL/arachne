use super::*;
type Face = [[f64; 3]; 3];
type Inputs = (Vec<HighMesh>, Vec<usize>, Option<Vec<Face>>);

fn key(name: &str) -> String {
    let lower = name.trim().to_lowercase();
    for suffix in [
        "_low", "_high", "_cage", ".low", ".high", ".cage", "-low", "-high", "-cage",
    ] {
        if let Some(s) = lower.strip_suffix(suffix) {
            return s.to_owned();
        }
    }
    lower
}
#[derive(Deserialize)]
struct Names {
    nodes: Vec<Name>,
}
#[derive(Deserialize)]
struct Name {
    name: Option<String>,
}
struct Part {
    key: String,
    faces: Vec<[u32; 3]>,
    start: usize,
}
fn parts(model: &RegisteredGlb<'_>) -> Result<Vec<(usize, Part)>> {
    let names: Names = serde_json::from_slice(model.metadata)?;
    let mut result = Vec::new();
    let mut at = 0;
    for binding in &model.plan.primitives {
        let key = key(names.nodes[binding.node].name.as_deref().unwrap_or(""));
        let faces = model.primitive(binding)?.triangle_indices();
        let len = faces.len();
        result.push((
            binding.node,
            Part {
                key,
                faces,
                start: at,
            },
        ));
        at += len;
    }
    Ok(result)
}
pub(super) fn projection_inputs(
    geo: &BakeGeometry,
    source: &Source,
    high: &Path,
    pair: bool,
    cage: Option<&Path>,
) -> Result<Inputs> {
    if !pair && cage.is_none() {
        return Ok((vec![high_mesh(high)?], vec![], None));
    }
    let low = source
        .review_source
        .as_deref()
        .ok_or("按名称配对或使用外壳需 GLB 低模")?;
    let base = with_projection_geometry(low, parts)?;
    let mut by_node = BTreeMap::<i32, (String, usize, usize)>::new();
    for (node, part) in &base {
        let item = by_node
            .entry(*node as i32)
            .or_insert((part.key.clone(), part.start, 0));
        if item.1 + item.2 != part.start {
            return Err("低模面顺序不连续".into());
        }
        item.2 += part.faces.len();
    }
    let shell = if let Some(path) = cage {
        let verts = with_projection_geometry(path, |m| {
            let layout = parts(m)?;
            if layout.len() != base.len()
                || layout
                    .iter()
                    .zip(&base)
                    .any(|((a, x), (b, y))| a != b || x.faces != y.faces)
            {
                return Err("投射外壳需要与低模相同的节点、面和顶点顺序".into());
            }
            Ok(load_surface_frames(m)?.positions)
        })?;
        let mut corners = Vec::with_capacity(geo.nodes.len());
        for (&node, &poly) in geo.nodes.iter().zip(&geo.polygons) {
            let (_, start, len) = by_node.get(&node).ok_or(FACE_MISMATCH)?;
            if poly as usize >= *len {
                return Err(FACE_MISMATCH.into());
            }
            corners.push(*verts.get(*start + poly as usize).ok_or(FACE_MISMATCH)?);
        }
        Some(corners)
    } else {
        None
    };
    if !pair {
        return Ok((vec![high_mesh(high)?], vec![], shell));
    }
    let mut names = HashMap::new();
    let mut group = Vec::with_capacity(geo.nodes.len());
    for &node in &geo.nodes {
        let (name, _, _) = by_node.get(&node).ok_or(FACE_MISMATCH)?;
        if name.is_empty() {
            return Err("低模零件缺少名称".into());
        }
        let next = names.len();
        let (id, index) = *names.entry(name.clone()).or_insert((node, next));
        if id != node {
            return Err(format!("低模零件名重复 {name}").into());
        }
        group.push(index);
    }
    let mut buckets = vec![(Vec::new(), Vec::new()); names.len()];
    with_projection_geometry(high, |model| {
        let surface = load_surface_frames(model)?;
        for (_, part) in parts(model)? {
            if let Some(&(_, i)) = names.get(&part.key) {
                let (pos, norm) = &mut buckets[i];
                for j in part.start..part.start + part.faces.len() {
                    pos.push(surface.positions[j]);
                    norm.push(surface.shading[j].map(|p| p.map(|x| x as f32)));
                }
            }
        }
        Ok(())
    })?;
    for (name, (_, i)) in names {
        if buckets[i].0.is_empty() {
            return Err(format!("未找到配对高模 {name}，请检查 _low 和 _high 后缀").into());
        }
    }
    let meshes = buckets
        .into_iter()
        .map(|(p, n)| HighMesh::new(p, n))
        .collect::<std::result::Result<_, _>>()?;
    Ok((meshes, group, shell))
}
