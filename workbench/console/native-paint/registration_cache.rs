//! NPZ caches for a registered model's surface, original UVs, and guides.

mod parallel_deflate;
mod parallel_inflate;

use std::ffi::{c_char, CStr, CString};
use std::fmt::Write as _;
use std::fs::File;
use std::io::{self, BufReader, BufWriter, Error, ErrorKind, Read, Write};
use std::path::Path;
use std::path::PathBuf;
use std::slice::{from_raw_parts, from_raw_parts_mut};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

#[repr(C)]
pub struct Array {
    name: *const c_char,
    dtype: *const c_char,
    shape: *const usize,
    ndim: usize,
    fortran_order: bool,
    data: *const u8,
    size: usize,
}

fn write_npy_header(
    mut out: impl Write,
    dtype: &str,
    shape: &[usize],
    fortran_order: bool,
) -> io::Result<()> {
    let order = if fortran_order { "True" } else { "False" };
    let mut header = format!("{{'descr': '{dtype}', 'fortran_order': {order}, 'shape': (");
    for axis in shape {
        write!(header, "{axis}, ").unwrap();
    }
    header.push_str("), }");

    // NPY v1.0 has a 10-byte prefix. Align the numeric payload to 64 bytes.
    let padding = (10 + header.len() + 1).next_multiple_of(64) - 10 - header.len() - 1;
    header.extend(std::iter::repeat_n(' ', padding));
    header.push('\n');
    let length = u16::try_from(header.len())
        .map_err(|_| Error::new(ErrorKind::InvalidInput, "NPY header is too long"))?;
    out.write_all(b"\x93NUMPY\x01\x00")?;
    out.write_all(&length.to_le_bytes())?;
    out.write_all(header.as_bytes())
}

type CacheResult<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub(crate) struct NumericArray<'a> {
    dtype: &'a str,
    shape: &'a [usize],
    fortran_order: bool,
    bytes: ArrayBytes<'a>,
}

enum ArrayBytes<'a> {
    Shared(&'a [u8]),
    Scratch(&'a mut [u8]),
}

/// Numeric primitives have no padding and all bit patterns are valid.
pub(crate) unsafe trait Numeric: Copy + Default {
    const DTYPE: &'static str;
}

unsafe impl Numeric for u8 { const DTYPE: &'static str = "|u1"; }
unsafe impl Numeric for i16 { const DTYPE: &'static str = if cfg!(target_endian = "little") { "<i2" } else { ">i2" }; }
unsafe impl Numeric for i32 { const DTYPE: &'static str = if cfg!(target_endian = "little") { "<i4" } else { ">i4" }; }
unsafe impl Numeric for i64 { const DTYPE: &'static str = if cfg!(target_endian = "little") { "<i8" } else { ">i8" }; }
unsafe impl Numeric for f32 { const DTYPE: &'static str = if cfg!(target_endian = "little") { "<f4" } else { ">f4" }; }
unsafe impl Numeric for f64 { const DTYPE: &'static str = if cfg!(target_endian = "little") { "<f8" } else { ">f8" }; }
unsafe impl<T: Numeric, const N: usize> Numeric for [T; N] where [T; N]: Default {
    const DTYPE: &'static str = T::DTYPE;
}

// Numeric has no padding, accepts any bit pattern and the slice remains
// exclusively borrowed for the lifetime of the byte view.
fn numeric_bytes_mut<T: Numeric>(data: &mut [T]) -> &mut [u8] {
    unsafe { from_raw_parts_mut(data.as_mut_ptr().cast(), size_of_val(data)) }
}

impl<'a> NumericArray<'a> {
    pub(crate) fn new<T: Numeric>(data: &'a [T], shape: &'a [usize]) -> Self {
        debug_assert_eq!(data.len(), shape.iter().product::<usize>());
        // Numeric is limited to initialized, padding-free primitives.
        let bytes = unsafe { from_raw_parts(data.as_ptr().cast(), size_of_val(data)) };
        Self { dtype: T::DTYPE, shape, fortran_order: false, bytes: ArrayBytes::Shared(bytes) }
    }

    /// Use only for disposable atlas planes. Compression overwrites the input.
    pub(crate) fn scratch<T: Numeric>(data: &'a mut [T], shape: &'a [usize]) -> Self {
        debug_assert_eq!(data.len(), shape.iter().product::<usize>());
        let bytes = numeric_bytes_mut(data);
        Self { dtype: T::DTYPE, shape, fortran_order: false, bytes: ArrayBytes::Scratch(bytes) }
    }

    pub(crate) fn flags(data: &'a [u8], shape: &'a [usize]) -> Self {
        Self { dtype: "|b1", ..Self::new(data, shape) }
    }
}

pub(crate) fn write_npz<'a>(
    path: &Path, arrays: impl IntoIterator<Item = CacheResult<(&'a str, NumericArray<'a>)>>,
) -> CacheResult<()> {
    write_npz_with_options(path, arrays, true)
}

pub(crate) fn write_npz_with_options<'a>(
    path: &Path,
    arrays: impl IntoIterator<Item = CacheResult<(&'a str, NumericArray<'a>)>>,
    compressed: bool,
) -> CacheResult<()> {
    let mut zip = ZipWriter::new(BufWriter::new(File::create(path)?));
    let options = SimpleFileOptions::default().large_file(true);
    let options = if compressed {
        options.compression_method(CompressionMethod::Deflated).compression_level(Some(3))
    } else {
        options.compression_method(CompressionMethod::Stored)
    };
    for array in arrays {
        let (name, array) = array?;
        let filename = format!("{name}.npy");
        let data = match array.bytes {
            ArrayBytes::Scratch(bytes) if compressed && bytes.len() >= parallel_deflate::MIN_SIZE => {
                let mut header = Vec::new();
                write_npy_header(&mut header, array.dtype, array.shape, array.fortran_order)?;
                parallel_deflate::write(&mut zip, &filename, &header, bytes)?;
                continue;
            }
            ArrayBytes::Shared(bytes) => bytes,
            ArrayBytes::Scratch(bytes) => &*bytes,
        };
        zip.start_file(filename, options)?;
        write_npy_header(&mut zip, array.dtype, array.shape, array.fortran_order)?;
        zip.write_all(data)?;
    }
    zip.finish()?.flush()?;
    Ok(())
}

pub(crate) fn read_atlas_flags(path: &Path, side: usize) -> CacheResult<[Vec<u8>; 2]> {
    let mut archive = ZipArchive::new(BufReader::with_capacity(256 * 1024, File::open(path)?))?;
    let mut flags = [Vec::new(), Vec::new()];
    for (name, target) in ["protected", "collision"].into_iter().zip(&mut flags) {
        let mut member = archive.by_name(&format!("{name}.npy"))?;
        let (header, offset) = ArrayHeader::read(&mut member)?;
        let length = side * side;
        if header.dimensions != [side, side]
            || !matches!(header.dtype.to_bytes(), b"|u1" | b"|b1" | b"?" | b"bool")
            || member.size().checked_sub(offset as u64) != Some(length as u64)
        {
            return Err(invalid("原 UV 缓存保护区的像素格式无效").into());
        }
        target.resize(length, 0);
        member.read_exact(target)?;
        if member.read(&mut [0])? != 0 { return Err(invalid("extra atlas mask bytes").into()); }
        if header.fortran_order {
            for y in 0..side {
                for x in y + 1..side { target.swap(y * side + x, x * side + y); }
            }
        }
    }
    Ok(flags)
}

/// Write numeric NPY entries directly from contiguous arrays into an NPZ.
/// The caller only publishes the enclosing cache directory after success.
///
/// # Safety
/// The path and array metadata strings are null-terminated. Each shape has
/// ndim elements and each payload has size initialized bytes. These buffers
/// stay alive without mutation for the call. The error buffer is disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_registration_npz_v2(
    path: *const c_char,
    arrays: *const Array,
    count: usize,
    compressed: bool,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let path = unsafe { CStr::from_ptr(path) }.to_str()?;
        let arrays = unsafe { from_raw_parts(arrays, count) };
        let entries = arrays.iter().map(|array| {
            let name = unsafe { CStr::from_ptr(array.name) }.to_str()?;
            let dtype = unsafe { CStr::from_ptr(array.dtype) }.to_str()?;
            let shape = unsafe { from_raw_parts(array.shape, array.ndim) };
            let bytes = if array.size == 0 { &[] } else { unsafe { from_raw_parts(array.data, array.size) } };
            Ok((name, NumericArray { dtype, shape, fortran_order: array.fortran_order, bytes: ArrayBytes::Shared(bytes) }))
        });
        write_npz_with_options(Path::new(path), entries, compressed)
    })();
    write_error(result, error, capacity)
}

pub(crate) fn write_error(
    result: Result<(), Box<dyn std::error::Error>>,
    error: *mut u8,
    capacity: usize,
) -> usize {
    match result {
        Ok(()) => 0,
        Err(failure) => {
            let message = failure.to_string();
            let size = message.len().min(capacity);
            unsafe { from_raw_parts_mut(error, size) }.copy_from_slice(&message.as_bytes()[..size]);
            size
        }
    }
}

struct ArrayHeader {
    dtype: CString,
    dimensions: Vec<usize>,
    fortran_order: bool,
    item_size: usize,
}

fn invalid(message: &str) -> Error {
    Error::new(ErrorKind::InvalidData, message.to_owned())
}

fn unquote(value: &str) -> Option<&str> {
    let quote = value.chars().next()?;
    if quote == '\'' || quote == '"' {
        value.strip_prefix(quote)?.strip_suffix(quote)
    } else {
        None
    }
}

impl ArrayHeader {
    fn read(source: &mut impl Read) -> io::Result<(Self, usize)> {
        let mut prefix = [0_u8; 8];
        source.read_exact(&mut prefix)?;
        let (length, length_size) = match &prefix {
            b"\x93NUMPY\x01\x00" => {
                let mut length = [0_u8; 2];
                source.read_exact(&mut length)?;
                (usize::from(u16::from_le_bytes(length)), 2)
            }
            b"\x93NUMPY\x02\x00" | b"\x93NUMPY\x03\x00" => {
                let mut length = [0_u8; 4];
                source.read_exact(&mut length)?;
                (u32::from_le_bytes(length) as usize, 4)
            }
            _ => return Err(invalid("NPY magic or version is invalid")),
        };
        // Model caches contain primitive numeric arrays. NumPy also uses a
        // 10,000-byte limit for headers read without enabling pickle.
        if length > 10000 {
            return Err(invalid("NPY header is too long"));
        }
        let mut raw = vec![0_u8; length];
        source.read_exact(&mut raw)?;
        let header = std::str::from_utf8(&raw).map_err(|_| invalid("NPY header is not UTF-8"))?;
        Ok((Self::parse(header)?, prefix.len() + length_size + length))
    }

    fn parse(header: &str) -> io::Result<Self> {
        let malformed = || invalid("invalid numeric NPY header");
        let mut fields = header.trim().strip_prefix('{').and_then(|s| s.strip_suffix('}'))
            .ok_or_else(malformed)?.trim();
        let (mut dtype, mut dims, mut order) = (None, None, None);
        for _ in 0..3 {
            let (key, rest) = fields.split_once(':').ok_or_else(malformed)?;
            let rest = rest.trim_start();
            let (value, next) = if rest.starts_with('(') {
                let (shape, tail) = rest.split_once(')').ok_or_else(malformed)?;
                (shape, tail.trim_start().strip_prefix(',').unwrap_or(tail))
            } else {
                rest.split_once(',').unwrap_or((rest, ""))
            };
            let value = value.trim();
            match unquote(key.trim()) {
                Some("descr") if dtype.is_none() => {
                    dtype = Some(unquote(value).ok_or_else(malformed)?);
                }
                Some("fortran_order") if order.is_none() => {
                    order = Some(match value {
                        "True" => true,
                        "False" => false,
                        _ => return Err(malformed()),
                    });
                }
                Some("shape") if dims.is_none() => {
                    let shape = value.strip_prefix('(').ok_or_else(malformed)?.trim();
                    dims = Some(if shape.is_empty() {
                        vec![]
                    } else {
                        shape.trim_end_matches(',').split(',').map(|axis| {
                            axis.trim().parse::<usize>().map_err(|_| malformed())
                        }).collect::<io::Result<Vec<_>>>()?
                    });
                }
                _ => return Err(malformed()),
            }
            fields = next.trim();
        }
        if !fields.is_empty() {
            return Err(malformed());
        }
        let dtype = dtype.ok_or_else(malformed)?;
        let [endian, kind, size @ ..] = dtype.as_bytes() else {
            return Err(malformed());
        };
        let item_size = std::str::from_utf8(size).ok().and_then(|s| s.parse::<usize>().ok())
            .ok_or_else(malformed)?;
        let numeric = match kind {
            b'b' => item_size == 1,
            b'i' | b'u' => matches!(item_size, 1 | 2 | 4 | 8),
            b'f' => matches!(item_size, 2 | 4 | 8 | 16),
            b'c' => matches!(item_size, 8 | 16 | 32),
            _ => false,
        };
        if !numeric || !matches!(*endian, b'<' | b'>' | b'=' | b'|') {
            return Err(invalid("model cache dtype is not a primitive numeric type"));
        }
        Ok(Self {
            dtype: CString::new(dtype).map_err(|_| malformed())?,
            dimensions: dims.ok_or_else(malformed)?,
            fortran_order: order.ok_or_else(malformed)?,
            item_size,
        })
    }
}

fn byte_count(shape: &[usize], item_size: usize) -> io::Result<usize> {
    shape.iter().try_fold(item_size, |bytes, n| bytes.checked_mul(*n))
        .filter(|&bytes| bytes <= isize::MAX as usize)
        .ok_or_else(|| invalid("NPY dimensions overflow the buffer"))
}

fn sampled_length(size: usize, step: usize) -> usize {
    size.saturating_sub(step / 2).div_ceil(step)
}

fn read_grid(
    source: &mut impl Read,
    out: &mut [u8],
    header: &ArrayHeader,
    step: usize,
) -> io::Result<()> {
    let [height, width, ..] = header.dimensions[..] else {
        return Err(invalid("atlas must have two spatial axes"));
    };
    let channels = header.dimensions.get(2).copied().unwrap_or(1);
    // C layout stores complete texels along rows. Fortran layout stores
    // columns for each separate channel, so sample in the same storage order.
    let (planes, lines, texels, stride) = if header.fortran_order {
        (channels, width, height, header.item_size)
    } else {
        (1, height, width, channels * header.item_size)
    };
    if stride == 0 || texels == 0 {
        return Ok(());
    }
    let mut line = vec![0; texels * stride];
    let start = step / 2;
    let mut filtered = out.chunks_exact_mut(stride);
    for _ in 0..planes {
        for y in 0..lines {
            source.read_exact(&mut line)?;
            if y % step == start {
                for texel in line.chunks_exact(stride).skip(start).step_by(step) {
                    filtered.next().unwrap().copy_from_slice(texel);
                }
            }
        }
    }
    Ok(())
}

pub(crate) struct CacheReader(ZipArchive<BufReader<File>>);

pub(crate) enum FaceIndices {
    Narrow(Vec<i32>),
    Wide(Vec<i64>),
}

impl FaceIndices {
    pub(crate) fn read(cache: &mut CacheReader, member: &str, shape: &[Option<usize>], step: usize) -> CacheResult<Self> {
        Ok(match cache.array_format(member)? {
            (b'i', 4, _) => Self::Narrow(cache.array(member, shape, step)?),
            (b'i', 8, _) => Self::Wide(cache.array(member, shape, step)?),
            _ => return Err(invalid(&format!("模型缓存数组 {member} 的索引格式无效")).into()),
        })
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = i64> + '_ {
        let len = match self {
            Self::Narrow(values) => values.len(),
            Self::Wide(values) => values.len(),
        };
        (0..len).map(|i| match self {
            Self::Narrow(values) => i64::from(values[i]),
            Self::Wide(values) => values[i],
        })
    }

    pub(crate) fn view(&self) -> (*const u8, bool) {
        match self {
            Self::Narrow(values) => (values.as_ptr().cast(), false),
            Self::Wide(values) => (values.as_ptr().cast(), true),
        }
    }

    pub(crate) fn get(&self, index: usize) -> Option<i64> {
        match self {
            Self::Narrow(values) => values.get(index).copied().map(i64::from),
            Self::Wide(values) => values.get(index).copied(),
        }
    }

    pub(crate) fn retain_valid(&mut self, valid: &[u8]) {
        let mut flags = valid.iter();
        match self {
            Self::Narrow(values) => values.retain(|_| flags.next().is_some_and(|&valid| valid != 0)),
            Self::Wide(values) => values.retain(|_| flags.next().is_some_and(|&valid| valid != 0)),
        }
    }
}

#[derive(serde::Deserialize)]
pub(crate) struct MappingReport {
    pub(crate) uv_unchanged: bool,
    pub(crate) uv_before_sha256: Option<String>,
    #[serde(default)]
    pub(crate) view_names: Vec<String>,
    materials: Vec<MappingMaterial>,
}

#[derive(serde::Deserialize)]
struct MappingMaterial {
    name: String,
    file: String,
}

impl MappingReport {
    pub(crate) fn read(cache: &Path) -> CacheResult<Self> {
        Ok(serde_json::from_reader(BufReader::new(File::open(cache.join("geometry_report.json"))?))?)
    }

    pub(crate) fn atlas_path(&self, cache: &Path, material: &str) -> CacheResult<PathBuf> {
        let slot = self.materials.iter().find(|slot| slot.name == material)
            .ok_or("登记缓存缺少当前材质的原 UV")?;
        Ok(cache.join("mapping").join(format!("{}.npz", crate::glb_surface_cache::member(&slot.file)?)))
    }
}

impl CacheReader {
    pub(crate) fn open(path: &Path) -> CacheResult<Self> {
        Ok(Self(ZipArchive::new(BufReader::with_capacity(256 * 1024, File::open(path)?))?))
    }

    pub(crate) fn array_format(&mut self, name: &str) -> CacheResult<(u8, usize, Vec<usize>)> {
        let mut member = self.0.by_name(&format!("{name}.npy"))?;
        let (header, _) = ArrayHeader::read(&mut member)?;
        Ok((header.dtype.to_bytes()[1], header.item_size, header.dimensions))
    }

    pub(crate) fn has_array(&self, name: &str) -> bool {
        self.0.index_for_name(&format!("{name}.npy")).is_some()
    }

    pub(crate) fn uv_guide_cells(&mut self, atlas: usize, step: usize) -> CacheResult<Vec<u8>> {
        let side = atlas / step;
        let mut cells = vec![0; side * side];
        for (name, bit) in [("owner", 1), ("protected", 2), ("collision", 4)] {
            let mut member = self.0.by_name(&format!("{name}.npy"))?;
            let (header, offset) = ArrayHeader::read(&mut member)?;
            let sign = match (name, header.dtype.to_bytes()) {
                ("owner", [endian @ (b'<' | b'>' | b'=' | b'|'), b'i', ..]) => {
                    let little = *endian == b'<' || (*endian == b'=' && cfg!(target_endian = "little"));
                    Some(if little { header.item_size - 1 } else { 0 })
                }
                ("protected" | "collision", b"|u1" | b"|b1") => None,
                _ => return Err(invalid(&format!("原 UV 缓存数组 {name} 的格式无效")).into()),
            };
            if header.dimensions != [atlas, atlas] {
                return Err(invalid(&format!("原 UV 缓存数组 {name} 的尺寸无效")).into());
            }
            validate_member_size(&header, member.size(), offset)?;
            let mut line = vec![0; atlas * header.item_size];
            for row in 0..atlas {
                member.read_exact(&mut line)?;
                for (col, block) in line.chunks_exact(step * header.item_size).enumerate() {
                    let mut texels = block.chunks_exact(header.item_size);
                    let used = if let Some(sign) = sign {
                        texels.any(|texel| texel[sign] & 128 == 0)
                    } else {
                        texels.any(|texel| texel[0] != 0)
                    };
                    if used {
                        // Fortran members contain columns. The canvas origin is top-left.
                        let (x, y) = if header.fortran_order { (row / step, col) } else { (col, row / step) };
                        cells[(side - 1 - y) * side + x] |= bit;
                    }
                }
            }
            if member.read(&mut [0])? != 0 {
                return Err(invalid("extra bytes after the NPY payload").into());
            }
        }
        Ok(cells)
    }

    fn checked_header<T: Numeric>(
        member: &mut impl Read,
        size: u64,
        name: &str,
        shape: &[Option<usize>],
    ) -> CacheResult<ArrayHeader> {
        let (header, offset) = ArrayHeader::read(member)?;
        let dtype = header.dtype.to_bytes();
        let expected = T::DTYPE.as_bytes();
        let native_dtype = dtype == expected || (dtype.first() == Some(&b'=') && dtype[1..] == expected[1..]);
        if !(native_dtype || (expected == b"|u1" && dtype == b"|b1")) ||
            header.dimensions.len() != shape.len() ||
            header.dimensions.iter().zip(shape).any(|(&actual, target)| target.is_some_and(|n| n != actual))
        {
            return Err(invalid(&format!("模型缓存数组 {name} 的像素或三角面格式无效")).into());
        }
        validate_member_size(&header, size, offset)?;
        Ok(header)
    }

    /// Project a grid into a fresh mask without retaining its positions.
    /// Each callback writes only its own range. A failed acceleration attempt
    /// discards the partial mask before retrying the canonical ZIP stream.
    pub(crate) fn map_grid<T: Numeric>(
        &mut self,
        name: &str,
        shape: &[Option<usize>],
        step: usize,
        mut project: impl FnMut(usize, &[T], &mut [u8]) -> CacheResult<()>,
    ) -> CacheResult<Vec<u8>> {
        let path = format!("{name}.npy");
        let index = self.0.index_for_name(&path).ok_or("原 UV 缓存缺少坐标数组")?;
        let mut member = self.0.by_index(index)?;
        let size = member.size();
        let header = Self::checked_header::<T>(&mut member, size, name, shape)?;
        if step != 1 || header.fortran_order {
            drop(member);
            let values = self.array(name, shape, step)?;
            let mut mask = vec![0; values.len()];
            project(0, &values, &mut mask)?;
            return Ok(mask);
        }
        let bytes = byte_count(&header.dimensions, header.item_size)?;
        let unit = size_of::<T>();
        if unit == 0 || bytes % unit != 0 {
            return Err(invalid("模型缓存无法排列为指定的像素或三角面格式").into());
        }
        let count = bytes / unit;
        let mut mask = vec![0; count];
        drop(member);
        if parallel_inflate::visit::<T>(self, index, parallel_inflate::Output::Streaming(count), |first, values| {
            project(first,values,&mut mask[first..first+values.len()])
        })? { return Ok(mask); }
        let mut member = self.0.by_index(index)?;
        Self::checked_header::<T>(&mut member, size, name, shape)?;
        mask.fill(0);
        let stride = (4 * 1024 * 1024 / unit).max(1);
        let mut buffer = vec![T::default(); count.min(stride)];
        for first in (0..count).step_by(stride) {
            let values = &mut buffer[..(count - first).min(stride)];
            member.read_exact(numeric_bytes_mut(values))?;
            project(first, values, &mut mask[first..first+values.len()])?;
        }
        finish_payload(&mut member)?;
        Ok(mask)
    }

    pub(crate) fn array<T: Numeric>(
        &mut self, name: &str, shape: &[Option<usize>], step: usize,
    ) -> CacheResult<Vec<T>> {
        let mut member = self.0.by_name(&format!("{name}.npy"))?;
        let size = member.size();
        let header = Self::checked_header::<T>(&mut member, size, name, shape)?;
        let mut dimensions = header.dimensions.clone();
        if step == 0 || (step > 1 && !matches!(dimensions.len(), 2 | 3)) {
            return Err(invalid("原 UV 缓存的采样间隔或空间轴无效").into());
        }
        if step > 1 {
            dimensions[0] = sampled_length(dimensions[0], step);
            dimensions[1] = sampled_length(dimensions[1], step);
        }
        let bytes = byte_count(&dimensions, header.item_size)?;
        let unit = std::mem::size_of::<T>();
        if unit == 0 || bytes % unit != 0 {
            return Err(invalid("模型缓存无法排列为指定的像素或三角面格式").into());
        }
        let mut values = vec![T::default(); bytes / unit];
        // Read native independently flushed planes straight into their
        // final storage. Older, sampled and column-major grids stay portable.
        if step == 1 && !header.fortran_order && bytes >= parallel_deflate::MIN_SIZE
            && member.compression() == CompressionMethod::Deflated
            && crate::pixel_bands::worker_count(crate::pixel_bands::bake_limit()) > 1
        {
            drop(member);
            let index = self.0.index_for_name(&format!("{name}.npy")).ok_or("缓存数组已移除")?;
            if parallel_inflate::visit(self, index, parallel_inflate::Output::Full(&mut values), |_, _| Ok(()))? {
                return Ok(values);
            }
            member = self.0.by_index(index)?;
            Self::checked_header::<T>(&mut member, size, name, shape)?;
        }
        let output = numeric_bytes_mut(&mut values);
        read_payload(&mut member, output, &header, step)?;
        if header.fortran_order && dimensions.len() > 1 && bytes != 0 {
            let fortran = output.to_vec();
            for (mut row, item) in output.chunks_exact_mut(header.item_size).enumerate() {
                let mut column = 0;
                for &length in dimensions.iter().rev() {
                    column = column * length + row % length;
                    row /= length;
                }
                let start = column * header.item_size;
                item.copy_from_slice(&fortran[start..start + header.item_size]);
            }
        }
        Ok(values)
    }
}

fn validate_member_size(header: &ArrayHeader, size: u64, offset: usize) -> io::Result<()> {
    let source_size = byte_count(&header.dimensions, header.item_size)?;
    if size.checked_sub(offset as u64) != Some(source_size as u64) {
        return Err(invalid("ZIP entry size does not match NPY dimensions"));
    }
    Ok(())
}

fn read_payload(source: &mut impl Read, out: &mut [u8], header: &ArrayHeader, step: usize) -> io::Result<()> {
    if step > 1 && !header.dimensions.contains(&0) {
        read_grid(source, out, header, step)?;
    } else {
        source.read_exact(out)?;
    }
    finish_payload(source)
}

fn finish_payload(source: &mut impl Read) -> io::Result<()> {
    // Reading through EOF also runs the ZIP member CRC check.
    if source.read(&mut [0])? != 0 {
        return Err(invalid("extra bytes after the NPY payload"));
    }
    Ok(())
}

type Allocate = extern "C" fn(usize, *const c_char, *const usize, usize, bool, usize) -> *mut u8;

/// Read only the requested numeric members, optionally sampling a UV grid
/// while the archive streams through a single row buffer.
///
/// # Safety
/// The path and member strings are null-terminated, and names has count entries.
/// The callback borrows the metadata and returns a disjoint initialized buffer
/// of the supplied length, kept alive by the caller until this call returns.
/// The error buffer remains writable for capacity bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_read_registration_npz_v1(
    path: *const c_char,
    names: *const *const c_char,
    count: usize,
    step: usize,
    atlas: bool,
    allocate: Allocate,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let path = unsafe { CStr::from_ptr(path) }.to_str()?;
        let names = unsafe { from_raw_parts(names, count) };
        // These atlas members can span hundreds of MiB. Keep the decoder
        // supplied with compressed data across successive ZIP reads.
        let mut archive = ZipArchive::new(BufReader::with_capacity(256 * 1024, File::open(path)?))?;
        if step == 0 {
            return Err(invalid("atlas sampling step must be positive").into());
        }
        for (index, &name) in names.iter().enumerate() {
            let name = unsafe { CStr::from_ptr(name) }.to_str()?;
            let mut member = archive.by_name(&format!("{name}.npy"))?;
            let member_size = member.size();
            let mut source = &mut member;
            let (header, header_size) = ArrayHeader::read(&mut source)?;
            validate_member_size(&header, member_size, header_size)?;
            if atlas {
                let expected: &[usize] = if name == "xyz" { &[4096, 4096, 3] } else { &[4096, 4096] };
                if header.dimensions != expected {
                    return Err(invalid("首版要求已登记的 4K 示例模型 UV").into());
                }
            }
            let mut dims = header.dimensions.clone();
            if step > 1 {
                if !matches!(dims.len(), 2 | 3) {
                    return Err(invalid("atlas must have two spatial axes and optional channels").into());
                }
                dims[0] = sampled_length(dims[0], step);
                dims[1] = sampled_length(dims[1], step);
            }
            let size = byte_count(&dims, header.item_size)?;
            let out = allocate(index, header.dtype.as_ptr(), dims.as_ptr(), dims.len(), header.fortran_order, size);
            if out.is_null() {
                return Err(Error::other("could not allocate the model cache array").into());
            }
            let out = unsafe { from_raw_parts_mut(out, size) };
            read_payload(&mut source, out, &header, step)?;
        }
        Ok::<(), Box<dyn std::error::Error>>(())
    })();
    write_error(result, error, capacity)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uv_guide_marks_any_texel_per_block_and_flips_mixed_storage_orders() {
        let folder = std::env::temp_dir().join(format!("arachne-guide-atlas-{}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let file = folder.join("atlas.npz");
        let shape = [4, 4];
        let mut owner = [-1_i32; 16];
        owner[1] = 0;
        owner[15] = 32768;
        let mut protected = [0_u8; 16];
        protected[7] = 1;
        protected[8] = 1;
        let mut collision = [0_u8; 16];
        collision[11] = 1;
        write_npz(&file, [
            Ok(("owner", NumericArray::new(&owner, &shape))),
            Ok(("protected", NumericArray { fortran_order: true, ..NumericArray::flags(&protected, &shape) })),
            Ok(("collision", NumericArray::flags(&collision, &shape))),
        ]).unwrap();
        let mut cache = CacheReader::open(&file).unwrap();
        assert_eq!(cache.uv_guide_cells(4, 2).unwrap(), [2, 5, 1, 2]);
        assert!(cache.uv_guide_cells(6, 2).is_err());
        drop(cache);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn atlas_masks_from_legacy_fortran_bool_members_keep_the_same_texels() {
        let folder = std::env::temp_dir().join(format!("arachne-legacy-atlas-{}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let file = folder.join("legacy.npz");
        let shape = [3, 3];
        let protected = [0, 1, 1, 0, 1, 0, 1, 0, 0];
        let collision = [1, 0, 0, 1, 0, 0, 0, 1, 0];
        let grid_shape = [4, 4, 3];
        let grid: Vec<f32> = (0..48).map(|n| n as f32).collect();
        write_npz(&file, [
            Ok(("protected", NumericArray { fortran_order: true, ..NumericArray::flags(&protected, &shape) })),
            Ok(("collision", NumericArray::new(&collision, &shape))),
            Ok(("xyz", NumericArray { fortran_order: true, ..NumericArray::new(&grid, &grid_shape) })),
        ]).unwrap();
        let [actual, collisions] = read_atlas_flags(&file, 3).unwrap();
        assert_eq!(actual, [0, 0, 1, 1, 1, 0, 1, 0, 0]);
        assert_eq!(collisions, collision);
        assert!(read_atlas_flags(&file, 4).is_err());
        let mut cache = CacheReader::open(&file).unwrap();
        assert_eq!(cache.array::<u8>("protected", &[Some(3); 2], 1).unwrap(), actual);
        assert_eq!(cache.array::<[f32; 3]>("xyz", &[Some(4), Some(4), Some(3)], 2).unwrap(),
            [[5., 21., 37.], [13., 29., 45.], [7., 23., 39.], [15., 31., 47.]]);
        assert!(cache.array::<i32>("xyz", &[Some(4), Some(4), Some(3)], 2).is_err());
        drop(cache);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
