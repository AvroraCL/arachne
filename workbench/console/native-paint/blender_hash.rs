//! Hash a Blender file or its original UV stream without collecting the input.

use crate::file_hash::sha256_digest;
use crate::registration_cache::write_error;
use sha2::{Digest, Sha256};
use std::ffi::{c_char, CStr, OsStr};
use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::slice::from_raw_parts;

#[repr(C)]
pub struct UvObject {
    name: *const c_char,
    layers: usize,
}

#[repr(C)]
pub struct UvLayer {
    name: *const c_char,
    coordinates: *const [f32; 2],
    corners: usize,
}

type ReadLayer = extern "C" fn(usize, usize, &mut UvLayer) -> bool;

fn native_path(path: &CStr) -> Result<&Path, std::str::Utf8Error> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        Ok(Path::new(OsStr::from_bytes(path.to_bytes())))
    }
    #[cfg(not(unix))]
    {
        Ok(Path::new(OsStr::new(path.to_str()?)))
    }
}

/// Read a platform path and hash its file into a 32-byte output.
///
/// # Safety
/// Path is a readable null-terminated byte string. The initialized digest
/// and error buffers are writable, correctly sized and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_sha256_file_v1(
    path: *const c_char,
    digest: &mut [u8; 32],
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let path = native_path(unsafe { CStr::from_ptr(path) })?;
        *digest = sha256_digest(File::open(path)?)?;
        Ok(())
    })();
    write_error(result, error, capacity)
}

unsafe fn stream_uvs(
    objects: &[UvObject],
    read_layer: ReadLayer,
    mut write: impl FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let mut order: Vec<_> = objects
        .iter()
        .enumerate()
        .map(|(index, object)| (unsafe { CStr::from_ptr(object.name) }.to_bytes(), index))
        .collect();
    // UTF-8 byte ordering preserves the original object-name sort. Layer
    // names and corners follow the actual registration order supplied by Blender.
    order.sort_unstable();
    for (name, object) in order {
        write(name)?;
        for index in 0..objects[object].layers {
            let mut layer = UvLayer {
                name: std::ptr::null(),
                coordinates: std::ptr::null(),
                corners: 0,
            };
            if !read_layer(object, index, &mut layer) {
                return Err(io::Error::other("无法读取 Blender UV 图层"));
            }
            write(unsafe { CStr::from_ptr(layer.name) }.to_bytes())?;
            if layer.corners != 0 {
                let points = unsafe { from_raw_parts(layer.coordinates, layer.corners) };
                write_uv_points(points, &mut write)?;
            }
        }
    }
    Ok(())
}

pub(crate) fn write_uv_points(
    points: &[[f32; 2]],
    mut write: impl FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    if cfg!(target_endian = "little") {
        // A contiguous array of float pairs has no padding.
        let bytes = unsafe { from_raw_parts(points.as_ptr().cast(), size_of_val(points)) };
        write(bytes)?;
    } else {
        for &point in points {
            for coordinate in point {
                write(&coordinate.to_le_bytes())?;
            }
        }
    }
    Ok(())
}

/// Write the historical UV byte stream or return its SHA-256 when path is null.
///
/// # Safety
/// The object table has count entries with stable null-terminated UTF-8 names.
/// The callback cannot unwind, and a successful result supplies a readable name
/// and corner array valid until the next callback. Output buffers are disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_uv_stream_v1(
    path: *const c_char,
    objects: *const UvObject,
    count: usize,
    read_layer: ReadLayer,
    digest: *mut [u8; 32],
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let objects = if count == 0 {
            &[]
        } else {
            unsafe { from_raw_parts(objects, count) }
        };
        if path.is_null() {
            let digest = unsafe { digest.as_mut() }.ok_or("缺少 UV 指纹缓冲区")?;
            let mut hash = Sha256::new();
            unsafe {
                stream_uvs(objects, read_layer, |bytes| {
                    hash.update(bytes);
                    Ok(())
                })?;
            }
            *digest = hash.finalize().into();
        } else {
            let path = native_path(unsafe { CStr::from_ptr(path) })?;
            let mut output = BufWriter::new(File::create(path)?);
            unsafe {
                stream_uvs(objects, read_layer, |bytes| output.write_all(bytes))?;
            }
            output.flush()?;
        }
        Ok(())
    })();
    write_error(result, error, capacity)
}
