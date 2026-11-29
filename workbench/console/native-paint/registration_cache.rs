//! NPZ caches for a registered model's surface, original UVs, and guides.

use std::ffi::{c_char, CStr};
use std::fmt::Write as _;
use std::fs::File;
use std::io::{self, BufWriter, Error, ErrorKind, Write};
use std::slice::{from_raw_parts, from_raw_parts_mut};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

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

/// Write numeric NPY entries directly from contiguous arrays into an NPZ.
/// The caller only publishes the enclosing cache directory after success.
///
/// # Safety
/// The path and array metadata strings are null-terminated. Each shape has
/// ndim elements and each payload has size initialized bytes. These buffers
/// stay alive without mutation for the call. The error buffer is disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_registration_npz_v1(
    path: *const c_char,
    arrays: *const Array,
    count: usize,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let path = unsafe { CStr::from_ptr(path) }.to_str()?;
        let arrays = unsafe { from_raw_parts(arrays, count) };
        let mut zip = ZipWriter::new(BufWriter::new(File::create(path)?));
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .compression_level(Some(3))
            .large_file(true);
        for array in arrays {
            let name = unsafe { CStr::from_ptr(array.name) }.to_str()?;
            let dtype = unsafe { CStr::from_ptr(array.dtype) }.to_str()?;
            let shape = unsafe { from_raw_parts(array.shape, array.ndim) };
            zip.start_file(format!("{name}.npy"), options)?;
            write_npy_header(&mut zip, dtype, shape, array.fortran_order)?;
            if array.size != 0 {
                zip.write_all(unsafe { from_raw_parts(array.data, array.size) })?;
            }
        }
        zip.finish()?.flush()?;
        Ok::<(), Box<dyn std::error::Error>>(())
    })();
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
