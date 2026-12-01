//! File imports used by the remaining WebAssembly jobs and assets.

use super::{Failure, STAGE_LEN};
use std::io::{self, Read};

#[link(wasm_import_module = "files")]
extern "C" {
    fn new_stage(name: *mut u8) -> i32;
    fn open_read(path: *const u8, length: usize) -> i32;
    fn file_length(fd: i32) -> f64;
    fn read(fd: i32, data: *mut u8, length: usize, position: f64) -> i32;
    fn close(fd: i32);
    fn append_file(path: *const u8, length: usize, data: *const u8, bytes: usize) -> i32;
    fn write_exclusive(
        path: *const u8,
        length: usize,
        data: *const u8,
        bytes: usize,
        flush: i32,
    ) -> i32;
    fn rename(from: *const u8, from_length: usize, to: *const u8, to_length: usize) -> i32;
    fn remove_stage(path: *const u8, length: usize, unpublished: i32);
    fn exists(path: *const u8, length: usize) -> i32;
    fn ensure_dir(path: *const u8, length: usize) -> i32;
    fn clone_file(from: *const u8, from_length: usize, to: *const u8, to_length: usize) -> i32;
    fn take_error(output: *mut u8, length: usize) -> usize;
}

pub(crate) struct HostReader(i32);

impl HostReader {
    pub(crate) fn open(path: &str) -> Result<Option<Self>, Failure> {
        match unsafe { open_read(path.as_ptr(), path.len()) } {
            -2 => Ok(None),
            -1 => Err(Failure::Host),
            fd => Ok(Some(Self(fd))),
        }
    }

    pub(crate) fn tail(&self, limit: usize) -> Result<(Vec<u8>, bool), Failure> {
        let size = unsafe { file_length(self.0) };
        if size < 0.0 {
            return Err(Failure::Host);
        }
        let start = (size - limit as f64).max(0.0);
        let mut bytes = vec![0; (size - start) as usize];
        let count = self.read_at(&mut bytes, start).map_err(|_| Failure::Host)?;
        bytes.truncate(count);
        Ok((bytes, start > 0.0))
    }

    fn read_at(&self, bytes: &mut [u8], position: f64) -> io::Result<usize> {
        let count = unsafe { read(self.0, bytes.as_mut_ptr(), bytes.len(), position) };
        usize::try_from(count).map_err(|_| io::Error::other("host read failed"))
    }
}

impl Read for HostReader {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.read_at(bytes, -1.0)
    }
}

impl Drop for HostReader {
    fn drop(&mut self) {
        unsafe { close(self.0) };
    }
}

pub(crate) fn take_host_error() -> Option<String> {
    let mut bytes = [0; 64];
    let length = unsafe { take_error(bytes.as_mut_ptr(), bytes.len()) };
    (length != 0).then(|| String::from_utf8_lossy(&bytes[..length]).into_owned())
}

fn host_result(value: i32) -> Result<(), Failure> {
    if value == 0 {
        Ok(())
    } else {
        Err(Failure::Host)
    }
}

pub(crate) fn write(path: &str, bytes: &[u8], flush: bool) -> Result<(), Failure> {
    host_result(unsafe {
        write_exclusive(
            path.as_ptr(),
            path.len(),
            bytes.as_ptr(),
            bytes.len(),
            i32::from(flush),
        )
    })
}

pub(crate) fn append(path: &str, bytes: &[u8]) -> Result<(), Failure> {
    host_result(unsafe { append_file(path.as_ptr(), path.len(), bytes.as_ptr(), bytes.len()) })
}

pub(crate) fn replace(from: &str, to: &str) -> Result<(), Failure> {
    host_result(unsafe { rename(from.as_ptr(), from.len(), to.as_ptr(), to.len()) })
}

pub(crate) fn clone_snapshot(from: &str, to: &str) -> Result<(), Failure> {
    host_result(unsafe { clone_file(from.as_ptr(), from.len(), to.as_ptr(), to.len()) })
}

pub(crate) fn create_stage() -> Result<String, Failure> {
    let mut name = [0; STAGE_LEN];
    host_result(unsafe { new_stage(name.as_mut_ptr()) })?;
    String::from_utf8(name.to_vec()).map_err(|_| Failure::Host)
}

pub(crate) fn path_exists(path: &str) -> bool {
    unsafe { exists(path.as_ptr(), path.len()) != 0 }
}

pub(crate) fn prepare_directory(path: &str) -> Result<(), Failure> {
    host_result(unsafe { ensure_dir(path.as_ptr(), path.len()) })
}

pub(crate) fn clear_stage(stage: &str, unpublished: bool) {
    unsafe { remove_stage(stage.as_ptr(), stage.len(), i32::from(unpublished)) };
}
