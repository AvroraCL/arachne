//! Scratch planes for nested drawing composites, styles and spatial filters.

use crate::registration_cache::write_error;
use memmap2::MmapMut;
use std::fs::{File, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::Path;
use std::ptr::null_mut;
use std::slice::from_raw_parts_mut;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) type Pixel = [f32; 4];

const FILE_THRESHOLD: usize = 128 * 1024 * 1024;

enum Storage {
    Memory(Vec<Pixel>),
    Mapped(MmapMut),
}

pub struct DrawingScratch {
    storage: Storage,
    length: usize,
}

impl DrawingScratch {
    pub(crate) fn new(length: usize, spill: bool) -> io::Result<Self> {
        let bytes = length.checked_mul(size_of::<Pixel>())
            .filter(|&bytes| bytes <= isize::MAX as usize)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "drawing scratch is too large"))?;
        // Top-level groups and clipping stacks often cover just a small
        // part of a large canvas. Leave untouched zero pages to the OS.
        // Nested composites retain their existing file-backed spill policy.
        if !spill && bytes >= FILE_THRESHOLD {
            return Self::anonymous(length);
        }
        let storage = if spill && bytes >= FILE_THRESHOLD {
            let mut file = temporary_file(&std::env::temp_dir())?;
            // Extending by a write also defines the unwritten bytes on Windows.
            file.seek(SeekFrom::Start((bytes - 1) as u64))?;
            file.write_all(&[0])?;
            // Only our handle can access the newly zero-initialized file. The
            // map starts at page offset zero, so it is also aligned for Pixel.
            Storage::Mapped(unsafe { MmapMut::map_mut(&file)? })
        } else {
            let mut pixels = Vec::new();
            pixels.try_reserve_exact(length).map_err(io::Error::other)?;
            pixels.resize(length, [0.0; 4]);
            Storage::Memory(pixels)
        };
        Ok(Self { storage, length })
    }

    /// A zeroed plane which can be released before rendering another source.
    /// Anonymous pages avoid creating and touching a backing file for this
    /// short-lived allocation.
    pub(crate) fn anonymous(length: usize) -> io::Result<Self> {
        let bytes = length.checked_mul(size_of::<Pixel>())
            .filter(|&bytes| bytes <= isize::MAX as usize)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "drawing scratch is too large"))?;
        let storage = Storage::Mapped(MmapMut::map_anon(bytes)?);
        Ok(Self { storage, length })
    }

    pub(crate) fn pixels(&mut self) -> &mut [Pixel] {
        match &mut self.storage {
            Storage::Memory(pixels) => pixels,
            Storage::Mapped(map) => {
                // Every bit pattern is a valid f32. The map covers length
                // pixels and remains exclusively borrowed for this slice.
                unsafe { from_raw_parts_mut(map.as_mut_ptr().cast::<Pixel>(), self.length) }
            }
        }
    }
}

pub(crate) fn temporary_file(directory: &Path) -> io::Result<File> {
    static NEXT_FILE: AtomicU64 = AtomicU64::new(0);
    let serial = NEXT_FILE.fetch_add(1, Ordering::Relaxed);
    let instant = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let path = directory.join(format!("arachne-scratch-{}-{instant}-{serial}", std::process::id()));
    let mut options = OpenOptions::new();
    options.read(true).write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_DELETE_ON_CLOSE: u32 = 0x0400_0000;
        options.share_mode(0).custom_flags(FILE_FLAG_DELETE_ON_CLOSE);
    }
    let file = options.open(&path)?;
    #[cfg(unix)]
    std::fs::remove_file(path)?;
    Ok(file)
}

/// Allocate a scratch plane for a caller outside the native stack traversal.
/// # Safety
/// Output, pixels and error are independent writable destinations. Error
/// holds capacity bytes. The caller releases the handle once the borrowed
/// pixel view is no longer in use.
#[no_mangle]
pub unsafe extern "C" fn arachne_create_drawing_scratch_v1(
    length: usize, spill: bool, output: &mut *mut DrawingScratch, pixels: &mut *mut Pixel,
    error: *mut u8, capacity: usize,
) -> usize {
    *output = null_mut();
    *pixels = null_mut();
    let result = (|| {
        let mut scratch = Box::new(DrawingScratch::new(length, spill)?);
        *pixels = scratch.pixels().as_mut_ptr();
        *output = Box::into_raw(scratch);
        Ok(())
    })();
    write_error(result, error, capacity)
}

/// # Safety
/// Scratch was returned by arachne_create_drawing_scratch_v1 and is live.
/// No pixel views are accessed after release.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_drawing_scratch_v1(scratch: *mut DrawingScratch) {
    drop(unsafe { Box::from_raw(scratch) });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scratch_uses_zeroed_memory_and_file_backing() {
        let mut small = DrawingScratch::new(16, true).unwrap();
        assert!(matches!(small.storage, Storage::Memory(_)));
        assert_eq!(small.pixels(), &[[0.0; 4]; 16]);
        let count = FILE_THRESHOLD / size_of::<Pixel>();
        let mut top = DrawingScratch::new(count, false).unwrap();
        assert!(matches!(top.storage, Storage::Mapped(_)));
        assert_eq!(top.pixels()[0], [0.0; 4]);
        top.pixels()[count / 2] = [1.; 4];
        assert_eq!(top.pixels()[count - 1], [0.0; 4]);
        drop(top);
        let mut mapped = DrawingScratch::new(count, true).unwrap();
        assert!(matches!(mapped.storage, Storage::Mapped(_)));
        assert_eq!(mapped.pixels().len(), count);
        assert_eq!(mapped.pixels()[0], [0.0; 4]);
        assert_eq!(mapped.pixels()[count - 1], [0.0; 4]);
        mapped.pixels()[count - 1] = [0.25, 0.5, 0.75, 1.0];
        assert_eq!(mapped.pixels()[count - 1], [0.25, 0.5, 0.75, 1.0]);
        assert!(DrawingScratch::new(usize::MAX, true).is_err());
    }
}
