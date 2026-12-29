//! File imports for the in-process job log and preview reads.

use super::Failure;
use std::io::{self, Read};

#[link(wasm_import_module = "files")]
extern "C" {
    fn open_read(path: *const u8, length: usize) -> i32;
    fn file_length(fd: i32) -> f64;
    fn read(fd: i32, data: *mut u8, length: usize, position: f64) -> i32;
    fn close(fd: i32);
    fn append_file(path: *const u8, length: usize, data: *const u8, bytes: usize) -> i32;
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

    pub(crate) fn byte_len(&self) -> Result<u64, Failure> {
        let size = unsafe { file_length(self.0) };
        if size < 0.0 {
            return Err(Failure::Host);
        }
        Ok(size as u64)
    }

    pub(crate) fn tail(&self, limit: usize) -> Result<(Vec<u8>, bool), Failure> {
        let size = self.byte_len()? as f64;
        let start = (size - limit as f64).max(0.0);
        let mut bytes = vec![0; (size - start) as usize];
        let mut filled = 0;
        while filled < bytes.len() {
            let count = self.read_at(&mut bytes[filled..], start + filled as f64)
                .map_err(|_| Failure::Host)?;
            if count == 0 {
                break;
            }
            filled += count;
        }
        bytes.truncate(filled);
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

pub(crate) fn append(path: &str, bytes: &[u8]) -> Result<(), Failure> {
    let result = unsafe { append_file(path.as_ptr(), path.len(), bytes.as_ptr(), bytes.len()) };
    if result == 0 {
        Ok(())
    } else {
        Err(Failure::Host)
    }
}
