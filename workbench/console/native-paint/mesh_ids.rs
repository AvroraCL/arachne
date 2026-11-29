//! ID palettes for the writable faces of a registered GLB.

use crate::glb_binary::{split_glb, view_bytes, Accessor, Component};
use serde::{de::IgnoredAny, Deserialize};
use std::ffi::{c_char, CStr};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Color = [u8; 3];

const UV_FACES: &str = "网格烘焙缓存的像素与三角面索引不一致";
const FACE_BINDING: &str = "当前几何与登记模型的面编号不一致";
const COLOR_FORMAT: &str = "目标模型的 COLOR_0 顶点色格式无效";
const MISSING_COLOR: &str = "目标材质缺少 COLOR_0 顶点色，请改用物体 ID 或材质槽 ID";
const GRADIENT_COLOR: &str = "顶点色 ID 要求每个三角面颜色一致，渐变顶点色请改用物体 ID";
const INDEX_FORMAT: &str = "GLB 三角形索引无效";
const ACCESSOR_RANGE: &str = "GLB 顶点数据越界";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    nodes: Vec<Node>,
    meshes: Vec<Mesh>,
    accessors: Vec<Entry>,
    buffer_views: Vec<BufferView>,
}

#[derive(Deserialize)]
struct Node {
    mesh: Option<usize>,
}

#[derive(Deserialize)]
struct Mesh {
    primitives: Vec<Primitive>,
}

#[derive(Deserialize)]
struct Primitive {
    attributes: Attributes,
    indices: Option<usize>,
}

#[derive(Deserialize)]
struct Attributes {
    #[serde(rename = "POSITION")]
    position: usize,
    #[serde(rename = "COLOR_0")]
    color: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(rename = "type")]
    kind: String,
    count: usize,
    component_type: u32,
    buffer_view: Option<usize>,
    #[serde(default)]
    byte_offset: usize,
    #[serde(default)]
    normalized: bool,
    sparse: Option<IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BufferView {
    #[serde(default)]
    buffer: usize,
    #[serde(default)]
    byte_offset: usize,
    byte_length: usize,
    byte_stride: Option<usize>,
    #[serde(default)]
    extensions: ViewExtensions,
}

#[derive(Default, Deserialize)]
struct ViewExtensions {
    #[serde(rename = "EXT_meshopt_compression")]
    meshopt: Option<IgnoredAny>,
}

struct Rows<'a> {
    bytes: &'a [u8],
    shape: Accessor,
    component: Component,
}

impl<'a> Rows<'a> {
    fn read(binary: &'a [u8], document: &Document, entry: &Entry, columns: usize) -> Result<Self, &'static str> {
        if entry.sparse.is_some() {
            return Err("GLB 顶点数据格式无效或使用了稀疏访问器");
        }
        let component = Component::from_gltf(entry.component_type)
            .ok_or("GLB 顶点数据的分量类型无效")?;
        let view = entry.buffer_view.and_then(|index| document.buffer_views.get(index)).ok_or(ACCESSOR_RANGE)?;
        if view.buffer != 0 || view.extensions.meshopt.is_some() {
            return Err("请使用内嵌未压缩的 GLB 网格");
        }
        let row_size = columns * component.size();
        let shape = Accessor {
            view_start: view.byte_offset,
            view_size: view.byte_length,
            offset: entry.byte_offset,
            count: entry.count,
            columns,
            stride: view.byte_stride.unwrap_or(row_size),
            component: entry.component_type,
            normalized: entry.normalized && component != Component::F32,
        };
        if !(1..=3_000_000).contains(&shape.count) {
            return Err(ACCESSOR_RANGE);
        }
        let bytes = view_bytes(binary, &shape, row_size).ok_or(ACCESSOR_RANGE)?;
        if component == Component::F32 && bytes.chunks(shape.stride).any(|row|
            row[..row_size].chunks_exact(4).any(|v| !f32::from_le_bytes(v.try_into().unwrap()).is_finite()))
        {
            return Err("GLB 顶点数据包含无效数值");
        }
        Ok(Self { bytes, shape, component })
    }

    fn row(&self, index: usize) -> Option<&[u8]> {
        if index >= self.shape.count {
            return None;
        }
        let start = index * self.shape.stride;
        Some(&self.bytes[start..start + self.shape.columns * self.component.size()])
    }

    fn vertex_index(&self, index: usize) -> Option<usize> {
        usize::try_from(self.component.integer(self.row(index)?)?).ok()
    }

    fn color(&self, vertex: usize) -> Result<Color, &'static str> {
        let row = self.row(vertex).ok_or(INDEX_FORMAT)?;
        let size = self.component.size();
        Ok(std::array::from_fn(|channel| {
            let bytes = &row[channel * size..(channel + 1) * size];
            if self.component == Component::F32 {
                (f32::from_le_bytes(bytes.try_into().unwrap()).clamp(0.0, 1.0) * 255.0).round_ties_even() as u8
            } else if self.shape.normalized {
                (self.component.normalize(bytes).clamp(0.0, 1.0) * 255.0).round_ties_even() as u8
            } else {
                if self.component.integer(bytes).unwrap() > 0 { 255 } else { 0 }
            }
        }))
    }
}

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Face {
    node: i32,
    polygon: i32,
    atlas_index: usize,
}

fn reached_faces(ids: &[i32], owners: &[i32], nodes: &[i32], polygons: &[i32]) -> Result<Vec<Face>, &'static str> {
    let mut seen = vec![0_u8; nodes.len()];
    for &id in ids {
        let &face = owners.get(id as usize).ok_or(UV_FACES)?;
        *seen.get_mut(face as usize).ok_or(UV_FACES)? = 1;
    }
    let mut faces: Vec<_> = seen.into_iter().enumerate().filter(|&(_, reached)| reached != 0)
        .map(|(i, _)| Face { node: nodes[i], polygon: polygons[i], atlas_index: i }).collect();
    faces.sort_unstable();
    Ok(faces)
}

fn vertex_palette(glb: &[u8], faces: &[Face], output: &mut [Color]) -> Result<(), &'static str> {
    let (json, binary) = split_glb(glb).map_err(|_| "登记模型不是有效的 GLB 2.0")?;
    let document: Document = serde_json::from_slice(json).map_err(|_| "GLB 场景结构无效")?;
    let entry = |key| document.accessors.get(key).ok_or(ACCESSOR_RANGE);
    for mut faces in faces.chunk_by(|a, b| a.node == b.node) {
        let mesh = document.nodes.get(faces[0].node as usize).and_then(|node| node.mesh)
            .and_then(|id| document.meshes.get(id)).ok_or(FACE_BINDING)?;
        if faces[0].polygon < 0 {
            return Err(FACE_BINDING);
        }
        let mut offset = 0usize;
        for part in &mesh.primitives {
            let position: &Entry = entry(part.attributes.position)?;
            let indices: Option<&Entry> = part.indices.map(entry).transpose()?;
            let count = indices.unwrap_or(position).count;
            if !(1..=3_000_000).contains(&count) || count % 3 != 0 {
                return Err(INDEX_FORMAT);
            }
            let end = offset.checked_add(count / 3).ok_or(FACE_BINDING)?;
            let (reached, remaining) = faces.split_at(faces.partition_point(|face| (face.polygon as usize) < end));
            if !reached.is_empty() {
                let color = entry(part.attributes.color.ok_or(MISSING_COLOR)?)?;
                let columns = match color.kind.as_str() {
                    "VEC3" => 3,
                    "VEC4" => 4,
                    _ => return Err(COLOR_FORMAT),
                };
                if color.count != position.count {
                    return Err(COLOR_FORMAT);
                }
                let colors = Rows::read(binary, &document, color, columns)?;
                let indices = if let Some(indices) = indices {
                    let rows = Rows::read(binary, &document, indices, 1)?;
                    if indices.kind != "SCALAR" || rows.shape.normalized || rows.component == Component::F32 {
                        return Err(INDEX_FORMAT);
                    }
                    Some(rows)
                } else {
                    None
                };
                for face in reached {
                    let start = (face.polygon as usize - offset) * 3;
                    let read = |i| colors.color(match &indices {
                        Some(indices) => indices.vertex_index(i).ok_or(INDEX_FORMAT)?,
                        None => i,
                    });
                    let a = read(start)?;
                    if a != read(start + 1)? || a != read(start + 2)? {
                        return Err(GRADIENT_COLOR);
                    }
                    output[face.atlas_index] = a;
                }
            }
            faces = remaining;
            if faces.is_empty() {
                break;
            }
            offset = end;
        }
        if !faces.is_empty() {
            return Err(FACE_BINDING);
        }
    }
    Ok(())
}

#[repr(C)]
pub struct IdSurface {
    texels: *const i32,
    texel_count: usize,
    owners: *const i32,
    pixel_count: usize,
    nodes: *const i32,
    polygons: *const i32,
    face_count: usize,
}

/// Build the per-face palette of a registered GLB; unwritable faces stay black.
/// # Safety
/// Surface buffers are initialized for the lengths in the record. Output has
/// face_count entries and error has capacity bytes. Outputs are disjoint from
/// the initialized inputs and one another.
/// Path is a NUL-terminated UTF-8 string.
#[no_mangle]
pub unsafe extern "C" fn arachne_vertex_id_palette_v1(
    path: *const c_char, surface: &IdSurface, output: *mut Color, error: *mut u8, capacity: usize,
) -> usize {
    let result = (|| {
        let (path, ids, owners, nodes, polygons, output) = unsafe {
            (
                CStr::from_ptr(path), from_raw_parts(surface.texels, surface.texel_count),
                from_raw_parts(surface.owners, surface.pixel_count), from_raw_parts(surface.nodes, surface.face_count),
                from_raw_parts(surface.polygons, surface.face_count), from_raw_parts_mut(output, surface.face_count),
            )
        };
        let path = path.to_str().map_err(|_| "登记模型路径必须是 UTF-8")?;
        let glb = std::fs::read(path).map_err(|error| format!("读取顶点色 ID 源 GLB 失败：{error}"))?;
        let faces = reached_faces(ids, owners, nodes, polygons)?;
        output.fill([0; 3]);
        vertex_palette(&glb, &faces, output).map_err(str::to_owned)
    })();
    match result {
        Ok(()) => 0,
        Err(message) => {
            let count = message.len().min(capacity);
            unsafe { from_raw_parts_mut(error, count) }.copy_from_slice(&message.as_bytes()[..count]);
            count
        }
    }
}

/// Fill object IDs using a permutation of the 24-bit color key.
/// # Safety
/// Both arrays are disjoint and valid for count entries; output is writable.
#[no_mangle]
pub unsafe extern "C" fn arachne_object_id_palette_v1(nodes: *const i32, count: usize, output: *mut Color) {
    let (nodes, output) = unsafe { (from_raw_parts(nodes, count), from_raw_parts_mut(output, count)) };
    for (&node, rgb) in nodes.iter().zip(output) {
        let [_, r, g, b] = (node as u32).wrapping_add(1).wrapping_mul(0x79b951).to_be_bytes();
        *rgb = [r, g, b];
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reached_faces_deduplicate_and_ignore_unwritable_texels() {
        let owners = [3, -1, 2, 1, 2, 0];
        let nodes = [1, 2, 7, 4];
        let polygons = [0, 0, 10, 2];
        let faces = reached_faces(&[0, 2, 4], &owners, &nodes, &polygons).unwrap();
        assert_eq!(faces, [Face { node: 4, polygon: 2, atlas_index: 3 },
                           Face { node: 7, polygon: 10, atlas_index: 2 }]);
        assert!(reached_faces(&[1], &owners, &nodes, &polygons).is_err());
    }

    #[test]
    fn indexed_palette_skips_hidden_primitives_and_rejects_gradients() {
        let mut binary = vec![0; 72];
        for vertex in 0..6 {
            for channel in [if vertex == 3 { 0.0f32 } else { 0.5 }, 0.3, 1.25, 0.4] {
                binary.extend(channel.to_le_bytes());
            }
        }
        for index in [0u16, 1, 2, 0, 1, 3] {
            binary.extend(index.to_le_bytes());
        }
        for _ in 0..3 {
            for channel in [65535u16, 25700, 0] {
                binary.extend(channel.to_le_bytes());
            }
        }
        binary.extend([0, 0]);
        let doc = json!({
            "nodes":[{"mesh":0},{"mesh":1}],
            "meshes":[{"primitives":[
                {"attributes":{"POSITION":0}},
                {"attributes":{"POSITION":0,"COLOR_0":1},"indices":2}
            ]},{"primitives":[{"attributes":{"POSITION":3,"COLOR_0":4}}]}],
            "accessors":[
                {"bufferView":0,"componentType":5126,"count":6,"type":"VEC3"},
                {"bufferView":1,"componentType":5126,"count":6,"type":"VEC4"},
                {"bufferView":2,"componentType":5123,"count":6,"type":"SCALAR"},
                {"bufferView":0,"componentType":5126,"count":3,"type":"VEC3"},
                {"bufferView":3,"componentType":5123,"count":3,"type":"VEC3","normalized":true}
            ],
            "bufferViews":[
                {"byteOffset":0,"byteLength":72},
                {"byteOffset":72,"byteLength":96,"byteStride":16},
                {"byteOffset":168,"byteLength":12},
                {"byteOffset":180,"byteLength":18}
            ]
        });
        let mut bytes = serde_json::to_vec(&doc).unwrap();
        bytes.resize(bytes.len().next_multiple_of(4), b' ');
        let mut glb = b"glTF".to_vec();
        for value in [2, (28 + bytes.len() + binary.len()) as u32, bytes.len() as u32] {
            glb.extend(value.to_le_bytes());
        }
        glb.extend(b"JSON");
        glb.extend(bytes);
        glb.extend((binary.len() as u32).to_le_bytes());
        glb.extend(b"BIN\0");
        glb.extend(binary);

        let mut palette = [[0; 3]; 3];
        let faces = |polygon| [
            Face { node: 0, polygon, atlas_index: 0 },
            Face { node: 1, polygon: 0, atlas_index: 2 },
        ];
        vertex_palette(&glb, &faces(2), &mut palette).unwrap();
        assert_eq!(palette, [[128, 76, 255], [0, 0, 0], [255, 100, 0]]);
        assert_eq!(vertex_palette(&glb, &faces(0), &mut palette), Err(MISSING_COLOR));
        assert_eq!(vertex_palette(&glb, &faces(3), &mut palette), Err(GRADIENT_COLOR));
        assert_eq!(vertex_palette(&glb, &faces(4), &mut palette), Err(FACE_BINDING));
    }
}
