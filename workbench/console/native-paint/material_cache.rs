//! Share immutable decoded textures across material channels and preview frames.

use crate::drawing_scratch::temporary_file;
use crate::file_stamp::{file_stamp, FileStamp};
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

#[derive(Clone, Copy, Eq, PartialEq, Hash)]
enum Layout {
    Channels(u8),
    Graph,
}

#[derive(Clone, Eq, PartialEq, Hash)]
struct Key {
    file: PathBuf,
    layout: Layout,
    edge: usize,
    atlas_side: Option<usize>,
    profile: String,
}

pub struct MaterialImage {
    size: [usize; 2],
    pixels: Pixels,
    atlas_sampled: bool,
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

    pub(crate) fn atlas_mask(&self) -> Option<&[u8]> {
        self.atlas_sampled.then(|| self.pixels.bytes())
    }

    fn read(file: File, key: &Key) -> Result<Self> {
        if let Some(side) = key.atlas_side {
            let (size, pixels, atlas_sampled) =
                crate::material_raster::read_atlas_mask(BufReader::new(file), side)?;
            return Ok(Self { size, pixels: Pixels::Memory(pixels), atlas_sampled });
        }
        let reader = BufReader::new(file);
        let (size, pixels) = match key.layout {
            Layout::Channels(n) => read_material(reader, n, key.edge, &key.profile)?,
            Layout::Graph => crate::material_raster::read_graph_image(reader, &key.profile)?,
        };
        Ok(Self {
            size,
            pixels: Pixels::Memory(pixels),
            atlas_sampled: false,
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
            atlas_sampled: self.atlas_sampled,
        })
    }
}

struct Entry {
    image: Arc<MaterialImage>,
    stamp: Option<FileStamp>,
    resident_bytes: usize,
}

enum Policy {
    Preview { max_entries: usize, keep_active: bool },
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
            policy: Policy::Preview { max_entries: 16, keep_active: true } }
    }

    pub(crate) fn preview_image(&mut self, file: PathBuf, channels: u8) -> Result<Arc<MaterialImage>> {
        self.load(Key { file, layout: Layout::Channels(channels), edge: 2048, atlas_side: None, profile: String::new() }, None, false)
    }

    pub(crate) fn preview_mask(&mut self, file: PathBuf, side: usize) -> Result<Arc<MaterialImage>> {
        self.load(Key {
            file, layout: Layout::Channels(1), edge: 2048, atlas_side: Some(side), profile: String::new(),
        }, None, false)
    }

    pub(crate) fn bake_image(&mut self, file: PathBuf, channels: u8) -> Result<Arc<MaterialImage>> {
        self.load(Key {
            file, layout: Layout::Channels(channels), edge: 0, atlas_side: None, profile: String::new(),
        }, None, true)
    }

    pub(crate) fn bake_graph_image(&mut self, file: PathBuf, profile: &str,
        preview: Option<&mut Self>) -> Result<Arc<MaterialImage>> {
        self.load(Key {file, layout: Layout::Graph, edge: 0, atlas_side: None, profile: profile.to_owned()}, preview, true)
    }

    fn reserve_preview(&mut self, bytes: usize, max_entries: usize, keep_active: bool) -> bool {
        if bytes > self.budget || max_entries == 0 {
            return false;
        }
        // Hits move to the back. In a native preview frame the most recent
        // entries are still owned by the stack we are preparing. Evicting
        // those does not release memory now and causes a full decode loop
        // on the next frame when the stack is larger than the cache.
        let mut remaining = self.bytes;
        let mut discard = 0;
        for entry in self.entries.values() {
            if bytes <= self.budget - remaining && self.entries.len() - discard < max_entries {
                break;
            }
            if keep_active && Arc::strong_count(&entry.image) > 1 {
                return false;
            }
            remaining -= entry.resident_bytes;
            discard += 1;
        }
        if discard != 0 {
            self.entries.drain(..discard);
            self.bytes = remaining;
        }
        true
    }

    fn load(
        &mut self,
        key: Key,
        preview: Option<&mut Self>,
        spill: bool,
    ) -> Result<Arc<MaterialImage>> {
        match self.policy {
            Policy::Preview { max_entries, keep_active } => {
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
                if self.reserve_preview(bytes, max_entries, keep_active) {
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
                // A full-color node and an RGBA decal can share one decode
                // in either load order. Grayscale is private to graph nodes.
                let mut key = key;
                if matches!(key.layout, Layout::Graph) {
                    key.layout = Layout::Channels(4);
                    if let Some(entry) = self.entries.get(&key) {
                        return Ok(Arc::clone(&entry.image));
                    }
                    key.layout = Layout::Graph;
                }
                if let Some(entry) = self.entries.get(&key) {
                    return Ok(Arc::clone(&entry.image));
                }
                let mut image = if let Some(preview) = preview {
                    preview.load(key.clone(), None, false)?
                } else {
                    Arc::new(MaterialImage::read(File::open(&key.file)?, &key)?)
                };
                let mut bytes = image.pixels.bytes().len();
                if matches!(key.layout, Layout::Graph) && bytes == image.size[0] * image.size[1] * 4 {
                    key.layout = Layout::Channels(4);
                }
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
        Policy::Preview { max_entries, keep_active: false }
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
            layout: Layout::Channels(request.channels),
            edge: request.edge,
            atlas_side: None,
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

#[cfg(test)]
mod tests {
    use super::*;

    fn put(cache: &mut MaterialImageCache, name: &str, bytes: usize) -> Arc<MaterialImage> {
        let key = Key {
            file: name.into(), layout: Layout::Channels(1), edge: 0, atlas_side: None, profile: String::new(),
        };
        let image = Arc::new(MaterialImage {
            size: [bytes, 1], pixels: Pixels::Memory(vec![0; bytes]), atlas_sampled: false,
        });
        cache.entries.insert(key, Entry {
            image: Arc::clone(&image), stamp: None, resident_bytes: bytes,
        });
        cache.bytes += bytes;
        image
    }

    #[test]
    fn active_frame_does_not_evict_its_own_textures_or_discard_a_partial_prefix() {
        let mut cache = MaterialImageCache::preview_cache();
        cache.budget = 96;
        drop(put(&mut cache, "mask", 16));
        let first = put(&mut cache, "first", 64);
        assert!(!cache.reserve_preview(64, 16, true));
        assert_eq!((cache.bytes, cache.entries.len()), (80, 2));
        assert!(cache.reserve_preview(32, 16, true));
        assert_eq!((cache.bytes, cache.entries.len()), (64, 1));
        assert!(Arc::ptr_eq(&cache.entries[0].image, &first));
        drop(first);
        assert!(cache.reserve_preview(64, 16, true));
        assert_eq!((cache.bytes, cache.entries.len()), (0, 0));
    }

    #[test]
    fn standalone_views_retain_lru_semantics_and_native_entries_respect_both_limits() {
        let mut cache = MaterialImageCache::preview_cache();
        let view = put(&mut cache, "first", 4);
        assert!(!cache.reserve_preview(4, 1, true));
        assert!(!cache.reserve_preview(4, 0, false));
        assert!(!cache.reserve_preview(cache.budget + 1, 2, false));
        assert_eq!((cache.bytes, cache.entries.len()), (4, 1));
        assert!(cache.reserve_preview(4, 1, false));
        assert_eq!((cache.bytes, cache.entries.len()), (0, 0));
        assert_eq!(view.bytes().0.len(), 4);
    }
}
