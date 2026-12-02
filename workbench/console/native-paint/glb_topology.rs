//! Generate stable editor vertex and polygon IDs for the registered GLB.

use crate::glb_binary::Rows;
use crate::glb_header::json_chunk_size;
use crate::mesh_vectors::Point;
use crate::registered_glb::{RegisteredGlb, RegisteredLayout};
use serde::ser::{SerializeMap, SerializeSeq};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{ser::Formatter, value::RawValue};
use crate::file_hash::{digest_hex, update_sha256};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::ffi::{c_char, CStr};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Read, Write};
use std::path::Path;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const INVALID_GROUPS: &str = "GLB 建模拓扑标记无效";

#[derive(Deserialize)]
pub(crate) struct Document<'a> {
    #[serde(borrow)]
    accessors: Vec<Entry<'a>>,
    #[serde(borrow)]
    meshes: Vec<Mesh<'a>>,
}

impl Document<'_> {
    pub(crate) fn vertex_groups(&self, accessor: usize, count: usize) -> Result<Option<Vec<usize>>, &'static str> {
        self.accessors.get(accessor).ok_or(INVALID_GROUPS)?.groups("arachneVertexGroups", count)
    }
}

pub(crate) fn group_positions_agree(points: &[Point], ids: &[usize]) -> bool {
    points.iter().zip(ids).all(|(point, &id)| *point == points[id])
}

#[derive(Deserialize)]
struct Mesh<'a> {
    #[serde(borrow)]
    primitives: Vec<Entry<'a>>,
}

#[derive(Deserialize)]
struct Entry<'a> {
    #[serde(borrow)]
    extras: Option<&'a RawValue>,
}

impl Entry<'_> {
    fn groups(&self, key: &str, count: usize) -> Result<Option<Vec<usize>>, &'static str> {
        let Some(extras) = self.extras.filter(|value| value.get().starts_with('{')) else {
            return Ok(None);
        };
        let fields: HashMap<String, Option<&RawValue>> =
            serde_json::from_str(extras.get()).map_err(|_| INVALID_GROUPS)?;
        let Some(Some(group)) = fields.get(key) else {
            return Ok(None);
        };
        let ids: Vec<usize> = serde_json::from_str(group.get()).map_err(|_| INVALID_GROUPS)?;
        if ids.len() != count || ids.iter().any(|&id| id >= count) {
            return Err(INVALID_GROUPS);
        }
        Ok(Some(ids))
    }
}

#[repr(C)]
pub struct Primitive {
    mesh: usize,
    part: usize,
    accessor: usize,
    positions: *const Point,
    vertex_count: usize,
    face_count: usize,
}

struct Numbering {
    start: usize,
    count: usize,
    groups: Option<Vec<usize>>,
}

impl Serialize for Numbering {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut array = serializer.serialize_seq(Some(self.count))?;
        if let Some(groups) = &self.groups {
            for &id in groups {
                array.serialize_element(&(self.start + id))?;
            }
        } else {
            for id in self.start..self.start + self.count {
                array.serialize_element(&id)?;
            }
        }
        array.end()
    }
}

#[derive(Serialize)]
struct Groups {
    vertices: Numbering,
    polygons: Numbering,
}

struct Parts(Vec<((usize, usize), Groups)>);

impl Serialize for Parts {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for ((mesh, part), groups) in &self.0 {
            map.serialize_entry(&format!("{mesh}:{part}"), groups)?;
        }
        map.end()
    }
}

#[derive(Serialize)]
struct Topology<'a> {
    #[serde(rename = "modelSha256")]
    digest: &'a str,
    primitives: Parts,
}

struct Shape {
    mesh: usize,
    part: usize,
    accessor: usize,
    vertex_count: usize,
    face_count: usize,
}

/// Keep the on-disk JSON identical to existing registered files.
struct Separators;

impl Formatter for Separators {
    fn begin_array_value<W: Write + ?Sized>(&mut self, output: &mut W, first: bool) -> io::Result<()> {
        if first { Ok(()) } else { output.write_all(b", ") }
    }

    fn begin_object_key<W: Write + ?Sized>(&mut self, output: &mut W, first: bool) -> io::Result<()> {
        self.begin_array_value(output, first)
    }

    fn begin_object_value<W: Write + ?Sized>(&mut self, output: &mut W) -> io::Result<()> {
        output.write_all(b": ")
    }
}

fn number<F>(document: &Document<'_>, parts: impl IntoIterator<Item = Result<(Shape, F), &'static str>>)
    -> Result<Parts, &'static str>
where F: FnOnce(&[usize]) -> bool
{
    let mut topology = Vec::new();
    let mut seen = HashSet::new();
    let mut accessors = HashMap::new();
    let mut vertex = 0;
    let mut polygon = 0;
    for part in parts {
        let (part, positions_agree) = part?;
        let key = (part.mesh, part.part);
        if !seen.insert(key) {
            continue;
        }
        // A POSITION accessor is shared only within the same mesh.
        let start = *accessors.entry((part.mesh, part.accessor)).or_insert_with(|| {
            let start = vertex;
            vertex += part.vertex_count;
            start
        });
        let shared = document.vertex_groups(part.accessor, part.vertex_count)?;
        if shared.as_deref().is_some_and(|ids| !positions_agree(ids)) {
            return Err("GLB 建模顶点组包含不同位置的顶点");
        }
        let entry = document.meshes.get(part.mesh).and_then(|mesh| mesh.primitives.get(part.part))
            .ok_or(INVALID_GROUPS)?;
        let faces = entry.groups("arachneFaceGroups", part.face_count)?;
        topology.push((key, Groups {
            vertices: Numbering { start, count: part.vertex_count, groups: shared },
            polygons: Numbering { start: polygon, count: part.face_count, groups: faces },
        }));
        polygon += part.face_count;
    }
    Ok(Parts(topology))
}

fn write(output: impl Write, digest: &str, primitives: Parts) -> Result<(), Box<dyn std::error::Error>> {
    let mut output = BufWriter::new(output);
    let mut serializer = serde_json::Serializer::with_formatter(&mut output, Separators);
    Topology { digest, primitives }.serialize(&mut serializer)?;
    output.flush()?;
    Ok(())
}

/// Validate the full topology, then stream JSON to the caller's staging path.
///
/// # Safety
/// Metadata and descriptors have the given lengths. Every vertex pointer is
/// initialized for its vertex count. Path and digest are terminated UTF-8
/// strings. Error is disjoint and writable for capacity bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_glb_topology_v1(
    path: *const c_char,
    digest: *const c_char,
    metadata: *const u8,
    size: usize,
    parts: *const Primitive,
    count: usize,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| -> Result<(), Box<dyn std::error::Error>> {
        let path = unsafe { CStr::from_ptr(path) }.to_str()?;
        let digest = unsafe { CStr::from_ptr(digest) }.to_str()?;
        let metadata = unsafe { from_raw_parts(metadata, size) };
        let parts = unsafe { from_raw_parts(parts, count) };
        let document = serde_json::from_slice(metadata).map_err(|_| INVALID_GROUPS)?;
        let parts = parts.iter().map(|part| {
            let shape = Shape { mesh: part.mesh, part: part.part, accessor: part.accessor,
                vertex_count: part.vertex_count, face_count: part.face_count };
            Ok((shape, |ids: &[usize]| {
                let points = unsafe { from_raw_parts(part.positions, part.vertex_count) };
                group_positions_agree(points, ids)
            }))
        });
        let numbered = number(&document, parts)?;
        write(File::create(path)?, digest, numbered)
    })();
    match result {
        Ok(()) => 0,
        Err(failure) => {
            let message = failure.to_string();
            let len = capacity.min(message.len());
            unsafe { from_raw_parts_mut(error, len) }.copy_from_slice(&message.as_bytes()[..len]);
            len
        }
    }
}

fn raw_positions_agree(rows: &Rows<'_>, ids: &[usize]) -> bool {
    // ScenePlan has already required floating-point POSITION accessors.
    let point = |vertex| rows.row(vertex).unwrap().chunks_exact(4)
        .map(|bytes| f32::from_le_bytes(bytes.try_into().unwrap()));
    ids.iter().enumerate().all(|(vertex, &alias)| point(vertex).eq(point(alias)))
}

/// Build editor topology directly from a verified GLB, then publish it atomically.
pub fn write_registered_topology(
    baseline: &Path, digest: &str, output: &Path,
) -> Result<(), Box<dyn std::error::Error>> {
    const INVALID: &str = "登记模型不是有效的 GLB 2.0";
    let mut file = File::open(baseline)?;
    let size = file.metadata()?.len();
    let mut header = [0; 20];
    file.read_exact(&mut header)?;
    let json_size = json_chunk_size(&header, Some(size)).ok_or(INVALID)? as usize;
    let mut metadata = vec![0; json_size];
    file.read_exact(&mut metadata)?;
    let mut bin_header = [0; 8];
    file.read_exact(&mut bin_header)?;
    let binary_size = u32::from_le_bytes(bin_header[..4].try_into().unwrap()) as usize;
    if &bin_header[4..] != b"BIN\0" || binary_size as u64 != size - 28 - json_size as u64 {
        return Err(INVALID.into());
    }
    let layout = RegisteredLayout::parse(&metadata, binary_size, false, true);
    let prefix = layout.as_ref().map_or(0, |layout| layout.geometry_prefix(binary_size));
    let mut binary = Vec::with_capacity(prefix);
    (&mut file).take(prefix as u64).read_to_end(&mut binary)?;
    let mut hash = Sha256::new();
    hash.update(header);
    hash.update(&metadata);
    hash.update(bin_header);
    hash.update(&binary);
    // Texture data outside the geometry prefix still belongs to the fingerprint.
    update_sha256(file, &mut hash, &mut [0; 64 * 1024])?;
    if digest_hex(hash.finalize()) != digest {
        return Err("登记 GLB 指纹变化".into());
    }
    let model = layout?.bind(&metadata, &binary);
    write_model_topology(&model, digest, output)
}

pub(crate) fn write_model_topology(model: &RegisteredGlb<'_>, digest: &str, output: &Path)
    -> Result<(), Box<dyn std::error::Error>>
{
    let document = serde_json::from_slice(model.metadata).map_err(|_| INVALID_GROUPS)?;
    let parts = model.plan.primitives.iter().map(|part| {
        let primitive = model.primitive(part)?;
        let positions = primitive.positions;
        let vertex_count = positions.shape.count;
        let index_count = primitive.indices.as_ref().map_or(vertex_count, |rows| rows.shape.count);
        let shape = Shape { mesh: part.mesh, part: part.primitive, accessor: part.position,
            vertex_count, face_count: index_count / 3 };
        Ok((shape, move |ids: &[usize]| raw_positions_agree(&positions, ids)))
    });
    let primitives = number(&document, parts)?;
    let temporary = output.with_extension(format!("{}.tmp", std::process::id()));
    let file = OpenOptions::new().write(true).create_new(true).open(&temporary)?;
    let result = write(file, digest, primitives).and_then(|()| fs::rename(&temporary, output).map_err(Into::into));
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}
