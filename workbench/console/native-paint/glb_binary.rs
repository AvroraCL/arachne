//! Binary framing and strided numeric accessors for registered glTF 2.0 assets.

use serde::{de::IgnoredAny, Deserialize};
use std::ffi::{c_char, CStr};
use std::fs::OpenOptions;
use std::io::{self, BufWriter, Error, ErrorKind, Write};
use std::mem::MaybeUninit;
use std::path::Path;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn word(bytes: &[u8]) -> u32 {
    u32::from_le_bytes(bytes.try_into().unwrap())
}

fn chunk_ranges(data: &[u8]) -> Result<[usize; 2], u8> {
    if data.len() < 28 || &data[..4] != b"glTF" || word(&data[4..8]) != 2
        || word(&data[8..12]) as usize != data.len()
    {
        return Err(1);
    }
    let json_size = word(&data[12..16]) as usize;
    let json_end = 20usize.checked_add(json_size).ok_or(2_u8)?;
    let binary_start = json_end.checked_add(8).ok_or(2_u8)?;
    if &data[16..20] != b"JSON" || json_size % 4 != 0 || binary_start > data.len() {
        return Err(2);
    }
    let header = &data[json_end..binary_start];
    if &header[4..8] != b"BIN\0" || word(&header[..4]) as usize != data.len() - binary_start {
        return Err(3);
    }
    Ok([json_end, binary_start])
}

pub(crate) fn split_glb(data: &[u8]) -> Result<(&[u8], &[u8]), u8> {
    let [json_end, binary_start] = chunk_ranges(data)?;
    Ok((&data[20..json_end], &data[binary_start..]))
}

/// # Safety
/// Data is an initialized buffer of the supplied length. Ranges is a
/// disjoint output array. Its contents are only set on success.
#[no_mangle]
pub unsafe extern "C" fn arachne_glb_ranges_v1(
    data: *const u8,
    length: usize,
    ranges: &mut [MaybeUninit<usize>; 2],
) -> u8 {
    match chunk_ranges(unsafe { from_raw_parts(data, length) }) {
        Ok(values) => {
            *ranges = values.map(MaybeUninit::new);
            0
        }
        Err(status) => status,
    }
}

pub(crate) fn write_glb(path: &Path, json: &[u8], binary: &[u8]) -> io::Result<()> {
    let lengths = glb_lengths(json, binary)?;
    let mut output = BufWriter::new(OpenOptions::new().write(true).create_new(true).open(path)?);
    write_glb_chunks(&mut output, json, binary, lengths)?;
    output.flush()
}

pub(crate) fn write_glb_stream(output: &mut impl Write, json: &[u8], binary: &[u8]) -> io::Result<()> {
    write_glb_chunks(output, json, binary, glb_lengths(json, binary)?)
}

fn glb_lengths(json: &[u8], binary: &[u8]) -> io::Result<(usize, u32)> {
    let too_large = || Error::new(ErrorKind::InvalidInput, "GLB exceeds the 32-bit length fields");
    let padding = (4 - json.len() % 4) % 4;
    let json_length = json.len().checked_add(padding).ok_or_else(too_large)?;
    let total = 28usize.checked_add(json_length).and_then(|bytes| bytes.checked_add(binary.len()))
        .and_then(|bytes| u32::try_from(bytes).ok()).ok_or_else(too_large)?;
    Ok((json_length, total))
}

fn write_glb_chunks(
    output: &mut impl Write,
    json: &[u8],
    binary: &[u8],
    (json_length, total): (usize, u32),
) -> io::Result<()> {
    output.write_all(b"glTF")?;
    output.write_all(&2_u32.to_le_bytes())?;
    output.write_all(&total.to_le_bytes())?;
    output.write_all(&(json_length as u32).to_le_bytes())?;
    output.write_all(b"JSON")?;
    output.write_all(json)?;
    output.write_all(&b"   "[..json_length - json.len()])?;
    output.write_all(&(binary.len() as u32).to_le_bytes())?;
    output.write_all(b"BIN\0")?;
    output.write_all(binary)
}

/// # Safety
/// The path is a NUL-terminated UTF-8 string. Both inputs are initialized for
/// their declared lengths. Error is disjoint and writable for capacity bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_glb_v1(
    path: *const c_char,
    json: *const u8,
    json_size: usize,
    binary: *const u8,
    binary_size: usize,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let path = unsafe { CStr::from_ptr(path) };
    let (json, binary) = unsafe { (from_raw_parts(json, json_size), from_raw_parts(binary, binary_size)) };
    let result = path.to_str()
        .map_err(|e| Error::new(ErrorKind::InvalidInput, e))
        .and_then(|path| write_glb(Path::new(path), json, binary));
    match result {
        Ok(()) => 0,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => usize::MAX,
        Err(e) => {
            let message = e.to_string();
            let length = message.len().min(capacity);
            unsafe { from_raw_parts_mut(error, length) }.copy_from_slice(&message.as_bytes()[..length]);
            length
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Component {
    I8,
    U8,
    I16,
    U16,
    U32,
    F32,
}

impl Component {
    pub(crate) fn from_gltf(code: u32) -> Option<Self> {
        Some(match code {
            5120 => Self::I8,
            5121 => Self::U8,
            5122 => Self::I16,
            5123 => Self::U16,
            5125 => Self::U32,
            5126 => Self::F32,
            _ => return None,
        })
    }

    pub(crate) fn size(self) -> usize {
        match self {
            Self::I8 | Self::U8 => 1,
            Self::I16 | Self::U16 => 2,
            Self::U32 | Self::F32 => 4,
        }
    }

    pub(crate) fn normalize(self, bytes: &[u8]) -> f64 {
        match self {
            Self::I8 => (f64::from(bytes[0] as i8) / 127.0).max(-1.0),
            Self::U8 => f64::from(bytes[0]) / 255.0,
            Self::I16 => (f64::from(i16::from_le_bytes(bytes.try_into().unwrap())) / 32767.0).max(-1.0),
            Self::U16 => f64::from(u16::from_le_bytes(bytes.try_into().unwrap())) / 65535.0,
            Self::U32 => f64::from(word(bytes)) / f64::from(u32::MAX),
            Self::F32 => unreachable!(),
        }
    }

    pub(crate) fn integer(self, bytes: &[u8]) -> Option<i64> {
        Some(match self {
            Self::I8 => i64::from(bytes[0] as i8),
            Self::U8 => i64::from(bytes[0]),
            Self::I16 => i64::from(i16::from_le_bytes(bytes.try_into().unwrap())),
            Self::U16 => i64::from(u16::from_le_bytes(bytes.try_into().unwrap())),
            Self::U32 => i64::from(word(bytes)),
            Self::F32 => return None,
        })
    }

    fn float(self, bytes: &[u8], normalized: bool) -> f64 {
        match self {
            Self::F32 => f64::from(f32::from_le_bytes(bytes.try_into().unwrap())),
            _ if normalized => self.normalize(bytes),
            _ => self.integer(bytes).unwrap() as f64,
        }
    }
}

#[repr(C)]
pub struct Accessor {
    pub(crate) view_start: usize,
    pub(crate) view_size: usize,
    pub(crate) offset: usize,
    pub(crate) count: usize,
    pub(crate) columns: usize,
    pub(crate) stride: usize,
    pub(crate) component: u32,
    pub(crate) normalized: bool,
}

pub(crate) fn view_bytes<'a>(data: &'a [u8], spec: &Accessor, row_size: usize) -> Option<&'a [u8]> {
    let span = spec.count.checked_sub(1)?.checked_mul(spec.stride)?.checked_add(row_size)?;
    let local_end = spec.offset.checked_add(span)?;
    let view_end = spec.view_start.checked_add(spec.view_size)?;
    (local_end <= spec.view_size && view_end <= data.len() && row_size <= spec.stride)
        .then(|| &data[spec.view_start + spec.offset..spec.view_start + local_end])
}

pub(crate) const ACCESSOR_RANGE: &str = "GLB 顶点数据越界";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccessorDirectory {
    pub(crate) accessors: Vec<Entry>,
    buffer_views: Vec<BufferView>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    #[serde(rename = "type")]
    pub(crate) kind: String,
    pub(crate) count: usize,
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

pub(crate) struct Rows<'a> {
    bytes: &'a [u8],
    pub(crate) shape: Accessor,
    pub(crate) component: Component,
}

impl<'a> Rows<'a> {
    pub(crate) fn read(binary: &'a [u8], directory: &AccessorDirectory, entry: &Entry, columns: usize) -> Result<Self, &'static str> {
        if entry.sparse.is_some() {
            return Err("GLB 顶点数据格式无效或使用了稀疏访问器");
        }
        let component = Component::from_gltf(entry.component_type)
            .ok_or("GLB 顶点数据的分量类型无效")?;
        let view = entry.buffer_view.and_then(|index| directory.buffer_views.get(index)).ok_or(ACCESSOR_RANGE)?;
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

    pub(crate) fn row(&self, index: usize) -> Option<&[u8]> {
        if index >= self.shape.count {
            return None;
        }
        let start = index * self.shape.stride;
        Some(&self.bytes[start..start + self.shape.columns * self.component.size()])
    }

    pub(crate) fn vertex_index(&self, index: usize) -> Option<usize> {
        usize::try_from(self.component.integer(self.row(index)?)?).ok()
    }

    pub(crate) fn vector<const N: usize>(&self, index: usize) -> [f64; N] {
        debug_assert_eq!(self.shape.columns, N);
        let stride = self.component.size();
        let row = self.row(index).unwrap();
        std::array::from_fn(|i| self.component.float(&row[i * stride..(i + 1) * stride], self.shape.normalized))
    }

    pub(crate) fn rows(&self) -> impl Iterator<Item = &[u8]> {
        self.bytes.chunks(self.shape.stride).map(|row| &row[..self.shape.columns * self.component.size()])
    }
}

/// Copy packed or interleaved numeric data with optional integer normalization.
///
/// # Safety
/// Source and output buffers have their stated byte lengths and do not
/// overlap. For normalized integers, output is aligned for f64.
#[no_mangle]
pub unsafe extern "C" fn arachne_glb_accessor_v1(
    data: *const u8,
    data_size: usize,
    spec: &Accessor,
    output: *mut MaybeUninit<u8>,
    output_size: usize,
) -> u8 {
    let Some(component) = Component::from_gltf(spec.component) else { return 1 };
    if !(1..=4).contains(&spec.columns) || !(1..=3_000_000).contains(&spec.count) {
        return 1;
    }
    let row_size = component.size() * spec.columns;
    let data = unsafe { from_raw_parts(data, data_size) };
    let Some(bytes) = view_bytes(data, spec, row_size) else { return 1 };
    let rows = bytes.chunks(spec.stride).map(|row| &row[..row_size]);
    let normalize = spec.normalized && component != Component::F32;
    let scalars = spec.count * spec.columns;
    if normalize {
        if output_size != scalars * 8 {
            return 1;
        }
        let out = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<f64>>(), scalars) };
        for (dst, sample) in out.iter_mut().zip(rows.flat_map(|row| row.chunks_exact(component.size()))) {
            dst.write(component.normalize(sample));
        }
    } else {
        if output_size != scalars * component.size() {
            return 1;
        }
        if component == Component::F32
            && rows.clone().flat_map(|row| row.chunks_exact(4)).any(|v| !f32::from_bits(word(v)).is_finite())
        {
            return 2;
        }
        let copy = |source: &[u8], start: usize| unsafe {
            output.add(start).cast::<u8>().copy_from_nonoverlapping(source.as_ptr(), source.len());
        };
        if spec.stride == row_size {
            copy(bytes, 0);
        } else {
            for (row, bytes) in rows.enumerate() {
                copy(bytes, row * row_size);
            }
        }
    }
    0
}
