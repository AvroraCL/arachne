//! Generate stable editor vertex and polygon IDs for the registered GLB.

use crate::mesh_vectors::Point;
use serde::ser::{SerializeMap, SerializeSeq};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{ser::Formatter, value::RawValue};
use std::collections::{HashMap, HashSet};
use std::ffi::{c_char, CStr};
use std::fs::File;
use std::io::{self, BufWriter, Write};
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

unsafe fn number(document: &Document<'_>, parts: &[Primitive]) -> Result<Parts, &'static str> {
    let mut topology = Vec::new();
    let mut seen = HashSet::new();
    let mut accessors = HashMap::new();
    let mut vertex = 0;
    let mut polygon = 0;
    for part in parts {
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
        if let Some(ids) = &shared {
            let points = unsafe { from_raw_parts(part.positions, part.vertex_count) };
            if !group_positions_agree(points, ids) {
                return Err("GLB 建模顶点组包含不同位置的顶点");
            }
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
        let primitives = unsafe { number(&document, parts) }?;
        let mut output = BufWriter::new(File::create(path)?);
        let mut serializer = serde_json::Serializer::with_formatter(&mut output, Separators);
        Topology { digest, primitives }.serialize(&mut serializer)?;
        output.flush()?;
        Ok(())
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
