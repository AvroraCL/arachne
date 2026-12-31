//! Generate stable editor vertex and polygon IDs for the registered GLB.

use crate::glb_binary::Rows;
use crate::mesh_vectors::Point;
use crate::registered_glb::{with_registered_geometry, RegisteredGlb};
use serde::ser::{SerializeMap, SerializeSeq};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{ser::Formatter, value::RawValue};
use std::collections::{hash_map::Entry as Slot, HashMap, HashSet};
use std::ffi::{c_char, CStr};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::rc::Rc;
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
    groups: Option<Rc<Vec<usize>>>,
}

impl Serialize for Numbering {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut array = serializer.serialize_seq(Some(self.count))?;
        if let Some(groups) = &self.groups {
            for &id in groups.iter() {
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
        // Material splits share the vertex-group table. The FFI can supply
        // distinct position slices, so validate every part against that table.
        let (start, shared) = match accessors.entry((part.mesh, part.accessor)) {
            Slot::Occupied(slot) => slot.into_mut(),
            Slot::Vacant(slot) => {
                let groups = document.vertex_groups(part.accessor, part.vertex_count)?.map(Rc::new);
                let start = vertex;
                vertex += part.vertex_count;
                slot.insert((start, groups))
            }
        };
        if let Some(ids) = shared.as_ref() {
            if ids.len() != part.vertex_count {
                return Err(INVALID_GROUPS);
            }
            if !positions_agree(ids) {
                return Err("GLB 建模顶点组包含不同位置的顶点");
            }
        }
        let entry = document.meshes.get(part.mesh).and_then(|mesh| mesh.primitives.get(part.part))
            .ok_or(INVALID_GROUPS)?;
        let faces = entry.groups("arachneFaceGroups", part.face_count)?;
        topology.push((key, Groups {
            vertices: Numbering { start: *start, count: part.vertex_count, groups: shared.clone() },
            polygons: Numbering { start: polygon, count: part.face_count, groups: faces.map(Rc::new) },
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
    with_registered_geometry(baseline, Some((digest, "登记 GLB 指纹变化")), |model| {
        write_model_topology(model, digest, output)
    })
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

#[test]
fn shared_position_tables_keep_mesh_local_ids_and_validate_each_part() {
    let doc: Document<'_> = serde_json::from_str(r#"{
        "accessors":[{"extras":{"arachneVertexGroups":[0,1,0]}}],
        "meshes":[{"primitives":[{},{}]},{"primitives":[{}]}]
    }"#).unwrap();
    let plan = |count, agree| {
        let parts = [(0, 0, 3, true), (0, 1, count, agree), (1, 0, 3, true)];
        number(&doc, parts.into_iter().map(|(mesh, part, vertex_count, valid)| {
            let shape = Shape { mesh, part, accessor: 0, vertex_count, face_count: 1 };
            Ok((shape, move |_: &[usize]| valid))
        }))
    };
    let mut output = Vec::new();
    write(&mut output, "source", plan(3, true).unwrap()).unwrap();
    let data: serde_json::Value = serde_json::from_slice(&output).unwrap();
    assert_eq!(data["primitives"], serde_json::json!({
        "0:0":{"vertices":[0,1,0],"polygons":[0]},
        "0:1":{"vertices":[0,1,0],"polygons":[1]},
        "1:0":{"vertices":[3,4,3],"polygons":[2]}
    }));
    assert_eq!(plan(2, true).err(), Some(INVALID_GROUPS));
    assert_eq!(plan(3, false).err(), Some("GLB 建模顶点组包含不同位置的顶点"));
}
