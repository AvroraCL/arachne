//! Hash a Blender file or its original UV stream without collecting the input.

use crate::file_hash::sha256_digest;
use crate::registration_cache::write_error;
use sha2::{Digest, Sha256};
use std::ffi::{c_char, CStr, OsStr};
use std::fs::File;
use std::path::Path;
use std::slice::from_raw_parts;

#[repr(C)]
pub struct Chunk {
    data: *const u8,
    length: usize,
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
        let path = unsafe { CStr::from_ptr(path) };
        #[cfg(unix)]
        let path = {
            use std::os::unix::ffi::OsStrExt;
            OsStr::from_bytes(path.to_bytes())
        };
        #[cfg(not(unix))]
        let path = OsStr::new(path.to_str()?);
        *digest = sha256_digest(File::open(Path::new(path))?)?;
        Ok(())
    })();
    write_error(result, error, capacity)
}

/// Hash the ordered chunks supplied by the Blender adapter.
///
/// # Safety
/// The callback must not unwind, and returns 1 with a readable byte buffer,
/// 0 at the end, or a negative value on error. A supplied buffer stays valid
/// and disjoint from the digest until the next callback.
#[no_mangle]
pub unsafe extern "C" fn arachne_sha256_stream_v1(
    next: extern "C" fn(&mut Chunk) -> i8,
    digest: &mut [u8; 32],
) -> bool {
    let mut hash = Sha256::new();
    let mut chunk = Chunk {
        data: std::ptr::null(),
        length: 0,
    };
    loop {
        match next(&mut chunk) {
            0 => {
                *digest = hash.finalize().into();
                return true;
            }
            1 => {
                if chunk.length != 0 {
                    hash.update(unsafe { from_raw_parts(chunk.data, chunk.length) });
                }
            }
            _ => return false,
        }
    }
}
