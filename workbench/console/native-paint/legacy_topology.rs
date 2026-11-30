//! Recover original Blender vertices and polygons from annotated viewport GLBs.

use crate::file_hash::{digest_hex, sha256_reader};
use crate::glb_binary::Rows;
use crate::legacy_gltf::{legacy_values, LegacyGlb, Primitive, Result};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

const MISMATCH: &str = "视口网格与 Blender 的拓扑标记不一致";
const NO_MATCH: &str = "没有可验证的原拓扑，或旧模型文件已变化";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    source: PathBuf,
    source_sha256: String,
    baseline: PathBuf,
    model_sha256: String,
    annotated: PathBuf,
    out: PathBuf,
}

#[derive(Serialize)]
struct Part {
    vertices: Vec<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    polygons: Option<Vec<i32>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    model_sha256: &'a str,
    primitives: IndexMap<String, Part>,
    expected_primitives: usize,
    matched_primitives: usize,
    triangles: usize,
    polygons: usize,
}

fn corners_match<const N: usize>(
    a: &Rows<'_>,
    b: &Rows<'_>,
    original: &[usize],
    tagged: &[usize],
) -> Result<()> {
    for (&i, &j) in original.iter().zip(tagged) {
        if legacy_values::<N>(a, i)? != legacy_values::<N>(b, j)? {
            return Err(MISMATCH.into());
        }
    }
    Ok(())
}

fn tag(rows: &Rows<'_>, vertex: usize) -> Result<i32> {
    let [id] = legacy_values::<1>(rows, vertex)?;
    if id < 0. || id > f64::from(i32::MAX) || id.fract() != 0. {
        return Err(MISMATCH.into());
    }
    Ok(id as i32)
}

fn match_part(
    baseline: &LegacyGlb<'_>,
    annotated: &LegacyGlb<'_>,
    source: &Primitive,
    with_ids: &Primitive,
) -> Result<(Part, usize, usize)> {
    let original = baseline.indices(source)?;
    let tagged = annotated.indices(with_ids)?;
    if original.shape.count != tagged.shape.count {
        return Err(MISMATCH.into());
    }
    let read_indices = |rows: Rows<'_>| {
        (0..rows.shape.count)
            .map(|index| rows.vertex_index(index).ok_or(MISMATCH))
            .collect::<std::result::Result<Vec<_>, _>>()
    };
    let original = read_indices(original)?;
    let tagged = read_indices(tagged)?;
    let a_position = baseline.attribute(source, "POSITION", "VEC3", 3)?;
    let b_position = annotated.attribute(with_ids, "POSITION", "VEC3", 3)?;
    corners_match::<3>(&a_position, &b_position, &original, &tagged)?;
    for (name, kind, columns) in [("NORMAL", "VEC3", 3), ("TEXCOORD_0", "VEC2", 2)] {
        match (
            source.attributes.contains_key(name),
            with_ids.attributes.contains_key(name),
        ) {
            (false, false) => continue,
            (true, true) => {}
            _ => return Err(MISMATCH.into()),
        }
        let a = baseline.attribute(source, name, kind, columns)?;
        let b = annotated.attribute(with_ids, name, kind, columns)?;
        if columns == 3 {
            corners_match::<3>(&a, &b, &original, &tagged)?;
        } else {
            corners_match::<2>(&a, &b, &original, &tagged)?;
        }
    }

    let vertex_ids = annotated.attribute(with_ids, "_ARACHNE_VERTEX", "SCALAR", 1)?;
    let face_ids = annotated.attribute(with_ids, "_ARACHNE_POLYGON", "SCALAR", 1)?;
    let mut vertices = vec![-1; a_position.shape.count];
    let mut polygons = Vec::with_capacity(tagged.len() / 3);
    let mut unique = HashSet::new();
    for (original, tagged) in original.chunks_exact(3).zip(tagged.chunks_exact(3)) {
        let polygon = tag(&face_ids, tagged[0])?;
        for (&i, &j) in original.iter().zip(tagged) {
            let id = tag(&vertex_ids, j)?;
            if (vertices[i] != -1 && vertices[i] != id) || tag(&face_ids, j)? != polygon {
                return Err(MISMATCH.into());
            }
            vertices[i] = id;
        }
        unique.insert(polygon);
        polygons.push(polygon);
    }
    let (triangles, faces) = (polygons.len(), unique.len());
    let part = Part {
        vertices,
        polygons: (faces != triangles).then_some(polygons),
    };
    Ok((part, triangles, faces))
}

fn restore<'a>(
    digest: &'a str,
    baseline: &LegacyGlb<'_>,
    annotated: &LegacyGlb<'_>,
) -> Result<Report<'a>> {
    let (originals, annotations) = (&baseline.scene.meshes, &annotated.scene.meshes);
    if originals.len() != annotations.len() {
        return Err("视口网格顺序与 Blender 标记导出不一致".into());
    }
    let mut report = Report {
        model_sha256: digest,
        primitives: IndexMap::new(),
        expected_primitives: originals.iter().map(|mesh| mesh.primitives.len()).sum(),
        matched_primitives: 0,
        triangles: 0,
        polygons: 0,
    };
    for (mesh, (a, b)) in originals.iter().zip(annotations).enumerate() {
        if a.name != b.name || a.primitives.len() != b.primitives.len() {
            continue;
        }
        for (part, (source, with_ids)) in a.primitives.iter().zip(&b.primitives).enumerate() {
            if let Ok((ids, triangles, polygons)) =
                match_part(baseline, annotated, source, with_ids)
            {
                report.primitives.insert(format!("{mesh}:{part}"), ids);
                report.triangles += triangles;
                report.polygons += polygons;
            }
        }
    }
    report.matched_primitives = report.primitives.len();
    if report.matched_primitives == 0 {
        return Err(NO_MATCH.into());
    }
    Ok(report)
}

pub fn restore_legacy_topology(config: &Path) -> Result<()> {
    publish_topology(config, || Ok(()))
}

pub(crate) fn publish_topology(
    config: &Path,
    before_publish: impl FnOnce() -> std::io::Result<()>,
) -> Result<()> {
    let config: Config = serde_json::from_slice(&fs::read(config)?)?;
    let baseline = fs::read(config.baseline)?;
    let digest = digest_hex(Sha256::digest(&baseline));
    if digest != config.model_sha256 {
        return Err("视口模型指纹变化".into());
    }
    let annotated = fs::read(&config.annotated)?;
    let report = restore(
        &digest,
        &LegacyGlb::parse(&baseline)?,
        &LegacyGlb::parse(&annotated)?,
    )?;
    if sha256_reader(File::open(config.source)?)? != config.source_sha256 {
        return Err(NO_MATCH.into());
    }
    let temporary = config.annotated.with_extension("topology.tmp");
    let file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temporary)?;
    let mut writer = BufWriter::new(file);
    serde_json::to_writer(&mut writer, &report)?;
    writer.flush()?;
    drop(writer);
    before_publish()?;
    fs::rename(temporary, config.out)?;
    Ok(())
}
