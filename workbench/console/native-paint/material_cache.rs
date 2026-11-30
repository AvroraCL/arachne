//! Share immutable decoded textures across material channels and preview frames.

use crate::drawing_scratch::temporary_file;
use crate::material_raster::read_material;
use crate::registration_cache::write_error;
use indexmap::IndexMap;
use memmap2::{Mmap, MmapOptions};
use std::fs::File;
use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};
use std::ptr::null;
use std::slice::from_raw_parts;
use std::sync::Arc;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Clone, Eq, PartialEq, Hash)]
struct Key {
    file: PathBuf,
    channels: u8,
    edge: usize,
    profile: String,
}

pub struct MaterialImage {
    size: [usize; 2],
    pixels: Pixels,
}

enum Pixels {
    Memory(Vec<u8>),
    Mapped(Mmap),
}

impl Pixels {
    fn bytes(&self) -> &[u8] {
        match self {
            Self::Memory(bytes) => bytes,
            Self::Mapped(bytes) => bytes,
        }
    }
}

impl MaterialImage {
    pub(crate) fn bytes(&self) -> (&[u8], [usize; 2]) {
        (self.pixels.bytes(), self.size)
    }

    fn read(file: File, key: &Key) -> Result<Self> {
        let (size, pixels) =
            read_material(BufReader::new(file), key.channels, key.edge, &key.profile)?;
        Ok(Self {
            size,
            pixels: Pixels::Memory(pixels),
        })
    }

    fn spill(&self) -> io::Result<Self> {
        let mut file = temporary_file(&std::env::temp_dir())?;
        file.write_all(self.pixels.bytes())?;
        // No other process can open the scratch file. The immutable map
        // keeps the bytes alive after the file handle is closed.
        let pixels = unsafe { MmapOptions::new().map(&file)? };
        Ok(Self {
            size: self.size,
            pixels: Pixels::Mapped(pixels),
        })
    }
}

#[cfg(unix)]
type FileStamp = (u64, u64, u64, i64, i64, i64, i64);

#[cfg(unix)]
fn file_stamp(file: &File) -> io::Result<FileStamp> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    Ok((
        metadata.dev(),
        metadata.ino(),
        metadata.len(),
        metadata.mtime(),
        metadata.mtime_nsec(),
        metadata.ctime(),
        metadata.ctime_nsec(),
    ))
}

#[cfg(windows)]
#[derive(Eq, PartialEq)]
#[repr(C)]
struct FileStamp {
    attributes: u32,
    created: [u32; 2],
    accessed: [u32; 2],
    written: [u32; 2],
    volume: u32,
    size: [u32; 2],
    links: u32,
    index: [u32; 2],
}

#[cfg(windows)]
fn file_stamp(file: &File) -> io::Result<FileStamp> {
    use std::mem::MaybeUninit;
    use std::os::windows::io::{AsRawHandle, RawHandle};
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(file: RawHandle, info: *mut FileStamp) -> i32;
    }
    let mut info = MaybeUninit::uninit();
    // This is BY_HANDLE_FILE_INFORMATION. A successful call fills its 13
    // DWORDs, including volume and index to detect replacement at a path.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut info = unsafe { info.assume_init() };
    info.accessed = [0; 2];
    Ok(info)
}

struct Entry {
    image: Arc<MaterialImage>,
    stamp: Option<FileStamp>,
    resident_bytes: usize,
}

enum Policy {
    Preview { max_entries: usize },
    Job,
}

pub struct MaterialImageCache {
    entries: IndexMap<Key, Entry>,
    budget: usize,
    bytes: usize,
    policy: Policy,
}

impl MaterialImageCache {
    pub(crate) fn bake_cache() -> Self {
        Self { entries: IndexMap::new(), budget: 256 * 1024 * 1024, bytes: 0, policy: Policy::Job }
    }

    pub(crate) fn preview_cache() -> Self {
        Self { entries: IndexMap::new(), budget: 96 * 1024 * 1024, bytes: 0,
            policy: Policy::Preview { max_entries: 16 } }
    }

    pub(crate) fn preview_image(&mut self, file: PathBuf, channels: u8) -> Result<Arc<MaterialImage>> {
        self.load(Key { file, channels, edge: 2048, profile: String::new() }, None, false)
    }

    pub(crate) fn bake_image(&mut self, file: PathBuf, channels: u8) -> Result<Arc<MaterialImage>> {
        self.bake_profiled_image(file, channels, "", None)
    }

    pub(crate) fn bake_profiled_image(&mut self, file: PathBuf, channels: u8, profile: &str,
        preview: Option<&mut Self>) -> Result<Arc<MaterialImage>> {
        self.load(Key {file, channels, edge: 0, profile: profile.to_owned()}, preview, true)
    }

    fn load(
        &mut self,
        key: Key,
        preview: Option<&mut Self>,
        spill: bool,
    ) -> Result<Arc<MaterialImage>> {
        match self.policy {
            Policy::Preview { max_entries } => {
                // Derive the stamp from the same open file we decode. A rename
                // over the path cannot cause pixels from a different version
                // to be cached under the old stamp.
                let file = File::open(&key.file)?;
                let stamp = file_stamp(&file)?;
                if let Some(entry) = self.entries.shift_remove(&key) {
                    if entry.stamp.as_ref() == Some(&stamp) {
                        let image = Arc::clone(&entry.image);
                        self.entries.insert(key, entry);
                        return Ok(image);
                    }
                    self.bytes -= entry.resident_bytes;
                }
                let image = Arc::new(MaterialImage::read(file, &key)?);
                let bytes = image.pixels.bytes().len();
                if bytes <= self.budget && max_entries > 0 {
                    while bytes > self.budget - self.bytes || self.entries.len() >= max_entries {
                        self.bytes -= self.entries.shift_remove_index(0).unwrap().1.resident_bytes;
                    }
                    self.entries.insert(
                        key,
                        Entry {
                            image: Arc::clone(&image),
                            stamp: Some(stamp),
                            resident_bytes: bytes,
                        },
                    );
                    self.bytes += bytes;
                }
                Ok(image)
            }
            Policy::Job => {
                if let Some(entry) = self.entries.get(&key) {
                    return Ok(Arc::clone(&entry.image));
                }
                let mut image = if let Some(preview) = preview {
                    preview.load(key.clone(), None, false)?
                } else {
                    Arc::new(MaterialImage::read(File::open(&key.file)?, &key)?)
                };
                let mut bytes = image.pixels.bytes().len();
                if bytes > self.budget - self.bytes {
                    if !spill {
                        return Err("材质图像超过本次合成的内存预算".into());
                    }
                    image = Arc::new(image.spill()?);
                    bytes = 0;
                }
                self.entries.insert(
                    key,
                    Entry {
                        image: Arc::clone(&image),
                        stamp: None,
                        resident_bytes: bytes,
                    },
                );
                self.bytes += bytes;
                Ok(image)
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn arachne_create_material_image_cache_v1(
    budget: usize,
    max_entries: usize,
    preview: bool,
) -> *mut MaterialImageCache {
    let policy = if preview {
        Policy::Preview { max_entries }
    } else {
        Policy::Job
    };
    Box::into_raw(Box::new(MaterialImageCache {
        entries: IndexMap::new(),
        budget,
        bytes: 0,
        policy,
    }))
}

/// # Safety
/// The handle must be live and uniquely held by the caller.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_material_image_cache_v1(cache: *mut MaterialImageCache) {
    drop(unsafe { Box::from_raw(cache) });
}

/// # Safety
/// The caller holds a live cache, and the output is independent.
#[no_mangle]
pub extern "C" fn arachne_material_image_cache_stats_v1(
    cache: &MaterialImageCache,
    output: &mut [usize; 2],
) {
    *output = [cache.bytes, cache.entries.len()];
}

#[repr(C)]
pub struct ReadImage {
    path: *const u8,
    path_length: usize,
    profile: *const u8,
    profile_length: usize,
    edge: usize,
    channels: u8,
}

#[repr(C)]
pub struct ImageView {
    size: [usize; 2],
    pixels: *const u8,
    image: *const MaterialImage,
}

/// # Safety
/// Request strings have their declared lengths. Caches are null or live,
/// exclusive and distinct. Output and error are disjoint writable slots.
/// Each successful view owns a reference released by the caller.
#[no_mangle]
pub unsafe extern "C" fn arachne_load_material_image_v1(
    cache: *mut MaterialImageCache,
    preview: *mut MaterialImageCache,
    request: &ReadImage,
    spill: bool,
    output: &mut ImageView,
    error: *mut u8,
    capacity: usize,
) -> usize {
    output.image = null();
    let result = (|| {
        let path =
            std::str::from_utf8(unsafe { from_raw_parts(request.path, request.path_length) })?;
        let profile = std::str::from_utf8(unsafe {
            from_raw_parts(request.profile, request.profile_length)
        })?;
        let key = Key {
            file: Path::new(path).into(),
            channels: request.channels,
            edge: request.edge,
            profile: profile.into(),
        };
        let image = if let Some(cache) = unsafe { cache.as_mut() } {
            cache.load(key, unsafe { preview.as_mut() }, spill)?
        } else {
            Arc::new(MaterialImage::read(File::open(&key.file)?, &key)?)
        };
        *output = ImageView {
            size: image.size,
            pixels: image.pixels.bytes().as_ptr(),
            image: Arc::into_raw(image),
        };
        Ok(())
    })();
    write_error(result, error, capacity)
}

/// # Safety
/// The pointer owns the live reference returned by the load operation.
/// Views must no longer access this reference.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_material_image_v1(image: *const MaterialImage) {
    drop(unsafe { Arc::from_raw(image) });
}
