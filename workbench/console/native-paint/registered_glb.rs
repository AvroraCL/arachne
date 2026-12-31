//! Validate a registered GLB without expanding geometry into worker arrays.

use crate::file_hash::{digest_hex, update_sha256, HashWriter};
use crate::glb_binary::{create_glb, split_glb, AccessorDirectory, Component, Rows, ACCESSOR_RANGE};
use crate::glb_header::json_chunk_size;
use crate::glb_scene::{PrimitiveBinding, ScenePlan};
use crate::glb_writer::{glb_lengths, write_glb_header};
use serde::{de::IgnoredAny, Deserialize, Deserializer};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::ops::Range;
use std::path::Path;

type GeometryResult<T> = Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Document {
    buffers: Vec<Buffer>,
    #[serde(default)]
    images: Vec<Image>,
    #[serde(default)]
    materials: Vec<Material>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Buffer {
    byte_length: usize,
    #[serde(default, deserialize_with = "present")]
    uri: bool,
}

#[derive(Deserialize)]
struct Image {
    #[serde(default, deserialize_with = "present")]
    uri: bool,
}

fn present<'de, D: Deserializer<'de>>(input: D) -> Result<bool, D::Error> {
    IgnoredAny::deserialize(input).map(|_| true)
}

#[derive(Deserialize)]
struct Material {
    #[serde(default, deserialize_with = "optional_name")]
    name: Option<String>,
    extras: Option<Extras>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Extras {
    #[serde(default, deserialize_with = "optional_name")]
    source_material: Option<String>,
}

fn optional_name<'de, D: Deserializer<'de>>(source: D) -> Result<Option<String>, D::Error> {
    let raw = <&RawValue>::deserialize(source)?;
    Ok(serde_json::from_str(raw.get()).ok())
}

fn label(slot: Option<&Material>) -> &str {
    slot.and_then(|slot| slot.extras.as_ref().and_then(|extra| extra.source_material.as_deref())
        .filter(|name| !name.is_empty()).or(slot.name.as_deref())).unwrap_or("(none)")
}

pub(crate) struct RegisteredGlb<'a> {
    pub(crate) metadata: &'a [u8],
    pub(crate) binary: &'a [u8],
    document: Document,
    directory: AccessorDirectory,
    pub(crate) plan: ScenePlan,
}

struct RegisteredLayout {
    document: Document,
    directory: AccessorDirectory,
    plan: ScenePlan,
}

impl RegisteredLayout {
    fn parse(metadata: &[u8], binary_size: usize, registration: bool, embedded: bool) -> Result<Self, &'static str> {
        let document: Document = serde_json::from_slice(metadata).map_err(|_| "GLB 场景数据无效")?;
        if embedded && (!matches!(document.buffers.as_slice(), [buffer] if !buffer.uri &&
            (binary_size.saturating_sub(3)..=binary_size).contains(&buffer.byte_length)) ||
            document.images.iter().any(|image| image.uri))
        {
            return Err("请使用不依赖外部文件的登记 GLB");
        }
        let directory = serde_json::from_slice(metadata).map_err(|_| "GLB 顶点数据结构无效")?;
        let plan = ScenePlan::parse(metadata, registration)?;
        Ok(Self { document, directory, plan })
    }

    fn geometry_prefix(&self, binary_size: usize) -> usize {
        self.plan.primitives.iter()
            .flat_map(|part| [part.position as isize, part.indices, part.uv, part.normal])
            .filter_map(|index| usize::try_from(index).ok())
            .filter_map(|index| self.directory.view_end(index))
            .filter(|&end| end <= binary_size)
            .max()
            .unwrap_or(0)
    }

    fn bind<'a>(self, metadata: &'a [u8], binary: &'a [u8]) -> RegisteredGlb<'a> {
        let Self { document, directory, plan } = self;
        RegisteredGlb { metadata, binary, document, directory, plan }
    }
}

pub(crate) struct GlbFile {
    header: [u8; 20],
    pub(crate) metadata: Vec<u8>,
    bin_header: [u8; 8],
    binary: GlbBinary,
}

impl GlbFile {
    pub(crate) fn open(path: &Path) -> GeometryResult<Self> {
        const INVALID: &str = "登记模型不是有效的 GLB 2.0";
        let mut file = File::open(path)?;
        let size = file.metadata()?.len();
        let mut header = [0; 20];
        file.read_exact(&mut header)?;
        let json_size = json_chunk_size(&header, Some(size)).ok_or(INVALID)? as usize;
        let mut metadata = vec![0; json_size];
        file.read_exact(&mut metadata)?;
        let mut bin_header = [0; 8];
        file.read_exact(&mut bin_header)?;
        let binary_size = u32::from_le_bytes(bin_header[..4].try_into().unwrap()) as usize;
        let start = 28 + json_size as u64;
        if &bin_header[4..] != b"BIN\0" || binary_size as u64 != size - start {
            return Err(INVALID.into());
        }
        Ok(Self { header, metadata, bin_header, binary: GlbBinary { file, start, size: binary_size } })
    }

    pub(crate) fn same_payload(&mut self, other: &mut Self) -> io::Result<bool> {
        let left = &mut self.binary;
        let right = &mut other.binary;
        if left.size != right.size {
            return Ok(false);
        }
        left.file.seek(SeekFrom::Start(left.start))?;
        right.file.seek(SeekFrom::Start(right.start))?;
        let mut remaining = left.size;
        let chunk = remaining.min(256 * 1024);
        let mut a = vec![0; chunk];
        let mut b = vec![0; chunk];
        while remaining > 0 {
            let count = remaining.min(chunk);
            left.file.read_exact(&mut a[..count])?;
            right.file.read_exact(&mut b[..count])?;
            if a[..count] != b[..count] {
                return Ok(false);
            }
            remaining -= count;
        }
        Ok(left.file.read(&mut [0])? == 0 && right.file.read(&mut [0])? == 0)
    }

    /// Copy the original mesh and image payload without materializing it in RAM.
    pub(crate) fn write_with_metadata(self, path: &Path, json: &[u8]) -> GeometryResult<()> {
        self.write_extended(path, json, 0, |_| Ok(()))
    }

    pub(crate) fn binary_size(&self) -> usize {
        self.binary.size
    }

    /// Preserve every existing BIN byte and stream additional images after it.
    pub(crate) fn write_extended(
        self, path: &Path, json: &[u8], extra: usize,
        append: impl FnOnce(&mut BufWriter<File>) -> GeometryResult<()>,
    ) -> GeometryResult<()> {
        self.binary.write_extended(path,json,extra,append)
    }
}

impl GlbBinary {
    pub(crate) fn write_extended(
        self, path: &Path, json: &[u8], extra: usize,
        append: impl FnOnce(&mut BufWriter<File>) -> GeometryResult<()>,
    ) -> GeometryResult<()> {
        let GlbBinary { mut file, start, size } = self;
        let length = size.checked_add(extra).ok_or("GLB 数据过大")?;
        let lengths = glb_lengths(json, length)?;
        file.seek(SeekFrom::Start(start))?;
        create_glb(path, |target| {
            let mut output = BufWriter::with_capacity(256 * 1024, target);
            write_glb_header(&mut output, json, length, lengths)?;
            if io::copy(&mut file.take(size as u64 + 1), &mut output)? != size as u64 {
                return Err("编辑期间模型数据长度发生变化".into());
            }
            append(&mut output)?;
            output.flush()?;
            if output.get_ref().metadata()?.len() != u64::from(lengths.1) {
                return Err("模型输出长度无效".into());
            }
            Ok(())
        })
    }
}

fn header_hash(header: [u8; 20], metadata: &[u8], bin_header: [u8; 8]) -> Sha256 {
    let mut hash = Sha256::new();
    hash.update(header);
    hash.update(metadata);
    hash.update(bin_header);
    hash
}

pub(crate) struct GlbBinary {
    file: File,
    start: u64,
    size: usize,
}

impl GlbBinary {
    pub(crate) fn size(&self) -> usize { self.size }
    fn read_bytes(&mut self, count: usize) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::with_capacity(count);
        (&mut self.file).take(count as u64).read_to_end(&mut bytes)?;
        if bytes.len() != count {
            return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
        }
        Ok(bytes)
    }

    pub(crate) fn read_image(&mut self, range: Range<usize>) -> GeometryResult<Vec<u8>> {
        if range.is_empty() || range.end > self.size {
            return Err("GLB 内嵌贴图数据越界".into());
        }
        self.file.seek(SeekFrom::Start(self.start + range.start as u64))?;
        Ok(self.read_bytes(range.len())?)
    }
}

/// Embedded resources need the scene's references and individual BIN ranges.
pub(crate) fn with_registered_resources<T>(
    path: &Path,
    apply: impl FnOnce(&[u8], &ScenePlan, &mut GlbBinary) -> GeometryResult<T>,
) -> GeometryResult<T> {
    let GlbFile { metadata, mut binary, .. } = GlbFile::open(path)?;
    let layout = RegisteredLayout::parse(&metadata, binary.size, false, true)?;
    apply(&metadata, &layout.plan, &mut binary)
}

pub(crate) struct RegistrationSource<'a> {
    pub(crate) model: RegisteredGlb<'a>,
    pub(crate) binary: GlbBinary,
    input_header_hash: Sha256,
}

impl RegistrationSource<'_> {
    /// Hash the input and normalized output while writing their common BIN once.
    pub(crate) fn write_normalized(&mut self, path: &Path, normalized: &[u8]) -> GeometryResult<(String, String)> {
        create_glb(path, |file| self.write_normalized_to(file, normalized))
    }

    fn write_normalized_to(&mut self, file: File, normalized: &[u8]) -> GeometryResult<(String, String)> {
        let prefix = self.model.binary;
        let binary = &mut self.binary;
        let lengths = glb_lengths(normalized, binary.size)?;
        let mut out = HashWriter::new(BufWriter::new(file));
        let mut input_hash = self.input_header_hash.clone();
        write_glb_header(&mut out, normalized, binary.size, lengths)?;
        out.write_all(prefix)?;
        input_hash.update(prefix);
        let mut remaining = binary.size - prefix.len();
        let mut block = [0; 64 * 1024];
        while remaining != 0 {
            let size = remaining.min(block.len());
            let bytes = &mut block[..size];
            binary.file.read_exact(bytes)?;
            out.write_all(bytes)?;
            input_hash.update(bytes);
            remaining -= size;
        }
        if binary.file.metadata()?.len() != binary.start + binary.size as u64 {
            return Err("登记 GLB 指纹变化".into());
        }
        Ok((out.finish()?, digest_hex(input_hash.finalize())))
    }
}

pub(crate) fn with_registration_source<T>(
    path: &Path, apply: impl FnOnce(RegistrationSource<'_>) -> GeometryResult<T>,
) -> GeometryResult<T> {
    let GlbFile { header, metadata, bin_header, mut binary } = GlbFile::open(path)?;
    let layout = RegisteredLayout::parse(&metadata, binary.size, true, true)?;
    let prefix = binary.read_bytes(layout.geometry_prefix(binary.size))?;
    let model = layout.bind(&metadata, &prefix);
    apply(RegistrationSource { model, binary, input_header_hash: header_hash(header, &metadata, bin_header) })
}

/// Keep only the bytes needed for mesh accessors in memory. When a fingerprint
/// is required, include the remaining BIN bytes in it without retaining them.
pub(crate) fn with_registered_geometry<T>(
    path: &Path, verification: Option<(&str, &'static str)>,
    apply: impl FnOnce(&RegisteredGlb<'_>) -> GeometryResult<T>,
) -> GeometryResult<T> {
    with_geometry(path, true, verification, |_, _, _| Ok((0, ())), |model, ()| apply(model))
}

pub(crate) fn with_projection_geometry<T>(
    path: &Path, apply: impl FnOnce(&RegisteredGlb<'_>) -> GeometryResult<T>,
) -> GeometryResult<T> {
    // High meshes can reference external images: ray projection uses only
    // their embedded geometry and never opens those images.
    with_geometry(path, false, None, |_, _, _| Ok((0, ())), |model, ()| apply(model))
}

pub(crate) fn with_authored_tangents<T>(
    path: &Path, apply: impl FnOnce(&RegisteredGlb<'_>, TangentScene) -> GeometryResult<T>,
) -> GeometryResult<T> {
    with_geometry(path, true, None, |metadata, layout, binary_size| {
        let scene: TangentScene = serde_json::from_slice(metadata)?;
        let prefix = layout.plan.primitives.iter().filter_map(|part| scene.accessor(part))
            .filter_map(|index| layout.directory.view_end(index))
            .filter(|&end| end <= binary_size).max().unwrap_or(0);
        Ok((prefix, scene))
    }, apply)
}

#[derive(Deserialize)]
pub(crate) struct TangentScene { meshes: Vec<TangentMesh> }
#[derive(Deserialize)]
struct TangentMesh { primitives: Vec<TangentPrimitive> }
#[derive(Deserialize)]
struct TangentPrimitive { attributes: TangentAttribute }
#[derive(Deserialize)]
struct TangentAttribute { #[serde(rename = "TANGENT")] tangent: Option<usize> }

impl TangentScene {
    pub(crate) fn has_tangents(&self) -> bool {
        self.meshes.iter().flat_map(|mesh| &mesh.primitives).any(|part| part.attributes.tangent.is_some())
    }

    pub(crate) fn accessor(&self, part: &PrimitiveBinding) -> Option<usize> {
        self.meshes[part.mesh].primitives[part.primitive].attributes.tangent
    }
}

fn with_geometry<T, A>(
    path: &Path, embedded: bool, verification: Option<(&str, &'static str)>,
    additional_geometry: impl FnOnce(&[u8], &RegisteredLayout, usize) -> GeometryResult<(usize, A)>,
    apply: impl FnOnce(&RegisteredGlb<'_>, A) -> GeometryResult<T>,
) -> GeometryResult<T> {
    let GlbFile { header, metadata, bin_header, mut binary } = GlbFile::open(path)?;
    let prepared = RegisteredLayout::parse(&metadata, binary.size, false, embedded)
        .map_err(Box::<dyn std::error::Error>::from)
        .and_then(|layout| {
            let (extra, data) = additional_geometry(&metadata, &layout, binary.size)?;
            let prefix = layout.geometry_prefix(binary.size).max(extra);
            Ok((layout, prefix, data))
        });
    let prefix = prepared.as_ref().map_or(0, |(_, prefix, _)| *prefix);
    let bytes = binary.read_bytes(prefix)?;
    if let Some((expected, changed)) = verification {
        let mut hash = header_hash(header, &metadata, bin_header);
        hash.update(&bytes);
        update_sha256(binary.file, &mut hash, &mut [0; 64 * 1024])?;
        if digest_hex(hash.finalize()) != expected {
            return Err(changed.into());
        }
    }
    let (layout, _, data) = prepared?;
    apply(&layout.bind(&metadata, &bytes), data)
}

pub(crate) struct ValidPrimitive<'a> {
    pub(crate) positions: Rows<'a>,
    pub(crate) indices: Option<Rows<'a>>,
    pub(crate) uv: Option<Rows<'a>>,
    pub(crate) normals: Option<Rows<'a>>,
}

impl ValidPrimitive<'_> {
    pub(crate) fn vertex_order(&self) -> impl Iterator<Item = usize> + '_ {
        let count = self.indices.as_ref().map_or(self.positions.shape.count, |rows| rows.shape.count);
        (0..count).map(|i| self.indices.as_ref().map_or(i, |rows| rows.vertex_index(i).unwrap()))
    }

    pub(crate) fn triangle_count(&self) -> usize {
        self.indices.as_ref().map_or(self.positions.shape.count, |rows| rows.shape.count) / 3
    }

    pub(crate) fn triangles(&self) -> impl ExactSizeIterator<Item = [u32; 3]> + '_ {
        let mut vertices = self.vertex_order();
        (0..self.triangle_count()).map(move |_| std::array::from_fn(|_| vertices.next().unwrap() as u32))
    }

    pub(crate) fn triangle_indices(&self) -> Vec<[u32; 3]> {
        self.triangles().collect()
    }

    pub(crate) fn hash_uv(&self, node: usize, digest: &mut Sha256) {
        digest.update((node as u32).to_le_bytes());
        // Packed glTF data is already in the UV signature's little-endian format.
        if let Some(bytes) = self.indices.as_ref().and_then(|rows| rows.packed(Component::U32)) {
            digest.update(bytes);
        } else if let Some(bytes) = self.indices.as_ref().and_then(|rows| rows.packed(Component::U16)) {
            // Widen compact indices into a bounded buffer in their original order.
            let mut block = [[0_u8; 4]; 256];
            for chunk in bytes.chunks(2 * block.len()) {
                for (dst, src) in block.iter_mut().zip(chunk.chunks_exact(2)) {
                    dst[..2].copy_from_slice(src);
                }
                digest.update(&block.as_flattened()[..chunk.len() * 2]);
            }
        } else {
            for index in self.vertex_order() {
                digest.update((index as u32).to_le_bytes());
            }
        }
        if let Some(uv) = &self.uv {
            if let Some(bytes) = uv.packed(Component::F32) {
                digest.update(bytes);
            } else if uv.component == Component::F32 {
                for row in uv.rows() {
                    digest.update(row);
                }
            } else {
                for i in 0..uv.shape.count {
                    for value in uv.vector::<2>(i) {
                        digest.update((value as f32).to_le_bytes());
                    }
                }
            }
        }
    }
}

impl<'a> RegisteredGlb<'a> {
    pub(crate) fn parse(glb: &'a [u8]) -> Result<Self, &'static str> {
        Self::parse_with_images(glb, true)
    }

    pub(crate) fn parse_geometry(glb: &'a [u8]) -> Result<Self, &'static str> {
        // A projection ray uses only the embedded mesh, even if the high
        // model still references textures on disk.
        Self::parse_with_images(glb, false)
    }

    fn parse_with_images(glb: &'a [u8], embedded: bool) -> Result<Self, &'static str> {
        let (metadata, binary) = split_glb(glb).map_err(|_| "登记模型不是有效的 GLB 2.0")?;
        Self::parse_chunks(metadata, binary, false, embedded)
    }

    pub(crate) fn parse_chunks(metadata: &'a [u8], binary: &'a [u8], registration: bool, embedded: bool) -> Result<Self, &'static str> {
        Ok(RegisteredLayout::parse(metadata, binary.len(), registration, embedded)?.bind(metadata, binary))
    }

    pub(crate) fn material_label(&self, index: isize) -> &str {
        label(self.document.materials.get(index as usize))
    }

    pub(crate) fn detached_material(&self, name: &str) -> bool {
        !self.plan.primitives.iter().any(|p| self.material_label(p.material) == name)
            && self.document.materials.iter().any(|m| label(Some(m)) == name)
            && crate::glb_scene::allows_detached_material(self.metadata)
    }

    pub(crate) fn uv_digest(&self) -> Result<String, &'static str> {
        let mut digest = Sha256::new();
        for part in &self.plan.primitives {
            self.primitive(part)?.hash_uv(part.node, &mut digest);
        }
        Ok(digest_hex(digest.finalize()))
    }

    pub(crate) fn read(&self, id: usize, kind: &str, columns: usize) -> Result<Rows<'a>, &'static str> {
        let directory = &self.directory;
        let entry = directory.accessors.get(id).ok_or(ACCESSOR_RANGE)?;
        if entry.kind != kind {
            return Err("GLB 顶点数据格式无效或使用了稀疏访问器");
        }
        self.read_entry(entry, columns)
    }

    pub(crate) fn read_entry(&self, entry: &crate::glb_binary::Entry, columns: usize) -> Result<Rows<'a>, &'static str> {
        Rows::read(self.binary, &self.directory, entry, columns)
    }

    pub(crate) fn primitive(&self, part: &PrimitiveBinding) -> Result<ValidPrimitive<'a>, &'static str> {
        let positions = self.read(part.position, "VEC3", 3)?;
        let vertices = positions.shape.count;
        let indices = (part.indices >= 0).then(|| self.read(part.indices as usize, "SCALAR", 1)).transpose()?;
        if indices.as_ref().is_some_and(|indices| !indices.indices_in_range(vertices)) {
            return Err("GLB 三角形索引无效");
        }
        let uv = (part.uv >= 0).then(|| self.read(part.uv as usize, "VEC2", 2)).transpose()?;
        let normals = (part.normal >= 0).then(|| self.read(part.normal as usize, "VEC3", 3)).transpose()?;
        if uv.iter().chain(normals.iter()).any(|rows| rows.shape.count != vertices) {
            return Err("GLB 顶点、法线或 UV 数量不一致");
        }
        Ok(ValidPrimitive { positions, indices, uv, normals })
    }
}

fn uv_signature(mesh: &RegisteredGlb<'_>, material: Option<&str>) -> Result<(String, bool), &'static str> {
    let mut digest = Sha256::new();
    let mut has_material = material.is_none();
    for part in &mesh.plan.primitives {
        let primitive = mesh.primitive(part)?;
        primitive.hash_uv(part.node, &mut digest);
        has_material |= primitive.uv.is_some() && material.is_some_and(|name| mesh.material_label(part.material) == name);
    }
    Ok((digest_hex(digest.finalize()), has_material))
}

/// Recompute the registered UV hash of an extracted model whose file hash has
/// already been verified, optionally requiring a named material with UVs.
pub fn registered_uv_matches(
    path: &Path, expected: &str, material: Option<&str>,
) -> Result<bool, Box<dyn std::error::Error>> {
    with_registered_geometry(path, None, |mesh| {
        let (actual, has_material) = uv_signature(mesh, material)?;
        Ok(actual == expected && (has_material || material.is_some_and(|name| mesh.detached_material(name))))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn uv_signature_skips_padding_and_widens_partial_index_blocks() {
        // Both encodings describe the same triangles, with padding around each accessor.
        let indices: Vec<u32> = [2, 0, 1].repeat(87);
        let uv = [-0.0_f32, 0.25, 1.0, 1.5, -0.5, 1.0];
        let mut expected = Sha256::new();
        expected.update(7_u32.to_le_bytes());
        for &index in &indices { expected.update(index.to_le_bytes()); }
        for value in uv { expected.update(value.to_le_bytes()); }
        let expected = expected.finalize();

        for (component, width, stride) in [(5125, 4, 8), (5123, 2, 8), (5125, 4, 12)] {
            let mut bytes = vec![0; 36];
            for row in uv.chunks_exact(2) {
                bytes.extend(row.iter().flat_map(|v| v.to_le_bytes()));
                bytes.resize(bytes.len() + stride - 8, 0xff);
            }
            let offset = bytes.len();
            bytes.extend([0xff; 4]);
            for index in &indices { bytes.extend(&index.to_le_bytes()[..width]); }
            bytes.extend([0xff; 4]);
            let directory: AccessorDirectory = serde_json::from_value(json!({
                "bufferViews":[{"byteLength":36},{"byteOffset":36,"byteLength":3*stride,"byteStride":stride},
                    {"byteOffset":offset,"byteLength":bytes.len()-offset}],
                "accessors":[{"bufferView":0,"count":3,"type":"VEC3","componentType":5126},
                    {"bufferView":1,"count":3,"type":"VEC2","componentType":5126},
                    {"bufferView":2,"byteOffset":4,"count":indices.len(),"type":"SCALAR","componentType":component}]
            })).unwrap();
            let read = |i: usize, n| Rows::read(&bytes, &directory, &directory.accessors[i], n).unwrap();
            let part = ValidPrimitive { positions: read(0, 3), indices: Some(read(2, 1)), uv: Some(read(1, 2)), normals: None };
            let mut actual = Sha256::new();
            part.hash_uv(7, &mut actual);
            assert_eq!(actual.finalize(), expected);
        }
    }

    #[test]
    fn hash_interleaved_normalized_uvs_in_original_index_order() {
        let mut binary = Vec::new();
        let positions = [[0.0_f32, 0., 0.], [1., 0., 0.], [0., 0., 1.]];
        for (position, uv) in positions.into_iter().zip([[0_u16, 0], [65535, 0], [31337, 65535]]) {
            binary.extend(position.into_iter().flat_map(f32::to_le_bytes));
            binary.extend(uv.into_iter().flat_map(u16::to_le_bytes));
        }
        binary.extend([2_u16, 0, 1, 0].into_iter().flat_map(u16::to_le_bytes));
        let mut json = serde_json::to_vec(&json!({
            "asset":{"version":"2.0"},"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],
            "meshes":[{"primitives":[{"attributes":{"POSITION":0,"TEXCOORD_0":1},"indices":2,"material":0}]}],
            "materials":[{"name":"历史名称","extras":{"sourceMaterial":"外壳"}}],
            "buffers":[{"byteLength":56}],
            "bufferViews":[{"buffer":0,"byteLength":48,"byteStride":16},{"buffer":0,"byteOffset":48,"byteLength":6}],
            "accessors":[{"bufferView":0,"count":3,"type":"VEC3","componentType":5126},
                {"bufferView":0,"byteOffset":12,"count":3,"type":"VEC2","componentType":5123,"normalized":true},
                {"bufferView":1,"count":3,"type":"SCALAR","componentType":5123}]
        })).unwrap();
        json.resize(json.len().next_multiple_of(4), b' ');
        let mut glb = b"glTF".to_vec();
        glb.extend([2, (28 + json.len() + binary.len()) as u32, json.len() as u32].into_iter().flat_map(u32::to_le_bytes));
        glb.extend(b"JSON");
        glb.extend(json);
        glb.extend((binary.len() as u32).to_le_bytes());
        glb.extend(b"BIN\0");
        glb.extend(binary);
        let expected = "fbdb5ecefcc022e28461674acdf7a7e22a6bfe5e9e9f31330de94e57bb37368d".to_owned();
        let model = RegisteredGlb::parse(&glb).unwrap();
        let p = model.primitive(&model.plan.primitives[0]).unwrap();
        assert_eq!(p.triangles().len(), 1);
        assert_eq!(p.triangles().next(), Some([2, 0, 1]));
        let unindexed = ValidPrimitive { indices: None, ..p };
        assert_eq!(unindexed.triangles().next(), Some([0, 1, 2]));
        assert_eq!(uv_signature(&model, Some("外壳")).unwrap(), (expected.clone(), true));
        assert_eq!(uv_signature(&model, Some("历史名称")).unwrap(), (expected, false));
    }
}
