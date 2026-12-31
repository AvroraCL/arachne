//! Reuse validated drawing paths across tiles, pressure previews and thumbnails.
//! Only immutable authored brush samples are retained. Brush assets, colors,
//! clipping, transforms and all pixel math still follow normal layer replay.
use super::super::{DocumentInput, MaskStroke};
use super::{Edit, Result, Stroke};
use crate::document_png::tile_cache;
use crate::pixel_bands::{bake_limit, for_each_task, worker_count};
use crate::stroke_blocks::Block;
use indexmap::IndexMap;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::rc::Rc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Target {
    Ink,
    Mask,
}

type Key = ([u8; 32], usize, bool, Target);

const BATCH: usize = 8;

struct Pending<'a, T> {
    block: Block<'a>,
    key: Key,
    cold: bool,
    ready: Option<Vec<T>>,
}

enum Paths {
    Ink(Box<[Rc<Stroke>]>),
    Mask(Box<[Rc<MaskStroke>]>),
}

trait Saved: From<Self::Source> {
    type Source: DeserializeOwned + Send;
    const TARGET: Target;
    fn retain(items: &[Self]) -> Option<(Paths, usize)>;
    fn append(paths: &Paths, out: &mut Vec<Self>) -> Result<()>;
}

impl Saved for Edit {
    type Source = Edit<Stroke>;
    const TARGET: Target = Target::Ink;
    fn retain(items: &[Self]) -> Option<(Paths, usize)> {
        let mut bytes = 0;
        let mut strokes = Vec::with_capacity(items.len());
        for edit in items {
            let Edit::Stroke(s) = edit else { return None };
            if s.retouch.is_some() || s.flood.is_some() {
                return None;
            }
            bytes += size_of::<Stroke>()
                + s.color.capacity()
                + s.brush_blend.as_ref().map_or(0, String::capacity)
                + s.geometry.brush_bytes()?;
            strokes.push(s.clone());
        }
        Some((Paths::Ink(strokes.into_boxed_slice()), bytes))
    }

    fn append(paths: &Paths, out: &mut Vec<Self>) -> Result<()> {
        let Paths::Ink(ink) = paths else {
            return Err(MISS.into());
        };
        out.extend(ink.iter().cloned().map(Edit::Stroke));
        Ok(())
    }
}

impl Saved for Rc<MaskStroke> {
    type Source = MaskStroke;
    const TARGET: Target = Target::Mask;
    fn retain(items: &[Self]) -> Option<(Paths, usize)> {
        let mut bytes = items.len() * size_of::<MaskStroke>();
        for mark in items {
            bytes += mark.geometry.brush_bytes()?;
        }
        Some((Paths::Mask(items.into()), bytes))
    }

    fn append(paths: &Paths, out: &mut Vec<Self>) -> Result<()> {
        let Paths::Mask(mask) = paths else {
            return Err(MISS.into());
        };
        out.extend_from_slice(mask);
        Ok(())
    }
}

struct Entry {
    paths: Paths,
    bytes: usize,
    touched: bool,
}

#[derive(Default)]
struct Cache {
    entries: IndexMap<Key, Entry>,
    bytes: usize,
    budget: usize,
    links: bool,
    transient: bool,
}

thread_local! {
    static CACHE: RefCell<Cache> = RefCell::default();
}

impl Cache {
    fn evict(&mut self, extra: usize) -> bool {
        while self.bytes + extra > self.budget / 2 || (extra > 0 && self.entries.len() >= 256) {
            if self.entries.first().is_none_or(|(_, e)| e.touched) {
                return false;
            }
            self.bytes -= self.entries.shift_remove_index(0).unwrap().1.bytes;
        }
        true
    }

    fn insert<T: Saved>(&mut self, key: Key, items: &[T]) -> Option<()> {
        let (paths, storage) = T::retain(items)?;
        // Entry, bucket, sample storage and both Rc counters per retained path.
        let bytes = size_of::<Entry>()
            + size_of::<Key>()
            + 64
            + storage
            + items.len() * 3 * size_of::<usize>();
        if bytes > self.budget / 2 {
            return None;
        }
        if self.evict(bytes)
            && (self.transient || tile_cache::resize(self.budget - self.bytes - bytes))
        {
            self.entries.insert(
                key,
                Entry {
                    paths,
                    bytes,
                    touched: true,
                },
            );
            self.bytes += bytes;
        }
        Some(())
    }

    fn prepare<'a, T: Saved>(&self, block: Block<'a>, jobs: &mut Vec<Pending<'a, T::Source>>) {
        let key = (
            Sha256::digest(block.stroke_block.as_bytes()).into(),
            block.count,
            block.inverted,
            T::TARGET,
        );
        let cold = self.budget >= 16 << 20
            && !block.inverted
            && (4096..=128 * 1024).contains(&block.stroke_block.len())
            && !self.entries.contains_key(&key)
            && !jobs.iter().any(|job| job.key == key);
        jobs.push(Pending {
            block,
            key,
            cold,
            ready: None,
        });
    }

    fn flush<T: Saved>(
        &mut self,
        jobs: &mut Vec<Pending<'_, T::Source>>,
        result: &mut Vec<T>,
    ) -> Result<()> {
        if jobs.is_empty() {
            return Ok(());
        }
        // Limit concurrent decoding to small, uncached preview paths. Jobs
        // borrow compressed input, and each expands at most 128 KiB of JSON.
        let cold = jobs.iter().filter(|job| job.cold).count();
        if cold > 1 {
            let workers = worker_count(cold.min(4).min(bake_limit()));
            if workers > 1 {
                for_each_task(jobs, workers, |_, job| {
                    if job.cold {
                        job.ready = job.block.read_small::<T::Source>();
                    }
                });
            }
        }
        // A preceding job can fill or evict entries. Recheck in authoring
        // order, keeping cache accounting, errors and Rc creation local.
        for job in jobs.drain(..) {
            self.block(job, result)?;
        }
        Ok(())
    }

    fn block<T: Saved>(&mut self, job: Pending<'_, T::Source>, result: &mut Vec<T>) -> Result<()> {
        let Pending {
            block, key, ready, ..
        } = job;
        if let Some(mut entry) = self.entries.shift_remove(&key) {
            T::append(&entry.paths, result)?;
            entry.touched = true;
            self.entries.insert(key, entry);
        } else {
            let start = result.len();
            let items = match ready {
                Some(items) => items,
                None => block.read::<T::Source>()?,
            };
            result.extend(items.into_iter().map(T::from));
            self.insert(key, &result[start..]);
        }
        Ok(())
    }
}

/// Keep at most 8 MiB of authored paths across export planning and tile
/// replay. A nested render inherits its caller's cache and memory limits.
pub(in crate::document_raster) fn export_paths() -> impl Drop {
    struct Restore(Option<Cache>);
    impl Drop for Restore {
        fn drop(&mut self) {
            if let Some(previous) = self.0.take() {
                CACHE.set(previous);
            }
        }
    }
    let empty = CACHE.with_borrow(|cache| cache.budget == 0);
    Restore(empty.then(|| {
        CACHE.replace(Cache {
            // The path cache may use half of the normal worker budget.
            budget: 16 << 20,
            transient: true,
            ..Cache::default()
        })
    }))
}

pub(crate) fn set_preview_cache_limit(limit: u64) -> usize {
    CACHE.with_borrow_mut(|cache| {
        cache.budget = limit.min(tile_cache::MAX_BYTES as u64) as usize;
        for entry in cache.entries.values_mut() {
            entry.touched = false;
        }
        cache.evict(0);
        cache.bytes + tile_cache::set_limit((cache.budget - cache.bytes) as u64)
    })
}

const MISS: &str = "ARACHNE_NEED_BRUSH_PATHS";

fn linked_key(item: &Value, target: Target) -> Option<Key> {
    let hash = item.get("strokeBlock")?.get("sha256")?.as_str()?;
    if hash.len() != 64 || !hash.is_ascii() {
        return None;
    }
    let mut bytes = [0; 32];
    for (i, b) in bytes.iter_mut().enumerate() {
        *b = u8::from_str_radix(&hash[2 * i..2 * i + 2], 16).ok()?;
    }
    let count = usize::try_from(item.get("count")?.as_u64()?).ok()?;
    let inverted = item.get("inverted").map_or(Some(false), Value::as_bool)?;
    Some((bytes, count, inverted, target))
}

/// A compact request may only borrow paths for this one render on the same
/// worker. Check all references before deciding whether a local tile is safe.
pub(crate) struct PreviewLinks;
impl Drop for PreviewLinks {
    fn drop(&mut self) {
        CACHE.with_borrow_mut(|cache| cache.links = false);
    }
}

pub(crate) fn preview_links(input: &DocumentInput) -> Result<PreviewLinks> {
    if !input.embedded_documents.is_empty() {
        return Err(MISS.into());
    }
    let layers = input
        .paint
        .image_documents
        .get(&input.image_document_id)
        .and_then(|doc| doc.get("layers")?.as_array())
        .ok_or(MISS)?;
    CACHE.with_borrow_mut(|cache| {
        let mut count = 0;
        for layer in layers {
            let masks = layer["maskStrokes"]
                .as_array()
                .map_or(&[][..], Vec::as_slice);
            for (items, target) in [
                (super::super::pixel_strokes(layer), Target::Ink),
                (masks, Target::Mask),
            ] {
                for item in items {
                    if item.get("strokeBlock").is_none_or(Value::is_string) {
                        continue;
                    }
                    let key = linked_key(item, target).ok_or(MISS)?;
                    let mut entry = cache.entries.shift_remove(&key).ok_or(MISS)?;
                    entry.touched = true;
                    cache.entries.insert(key, entry);
                    count += 1;
                }
            }
        }
        if count == 0 {
            return Err(MISS.into());
        }
        cache.links = true;
        Ok(PreviewLinks)
    })
}

pub(super) fn decode(strokes: &[Value]) -> Result<Vec<Edit>> {
    decode_paths(strokes)
}

pub(in crate::document_raster) fn decode_mask(strokes: &[Value]) -> Result<Vec<Rc<MaskStroke>>> {
    decode_paths(strokes)
}

fn decode_paths<T: Saved>(strokes: &[Value]) -> Result<Vec<T>> {
    CACHE.with_borrow_mut(|cache| {
        let mut result = Vec::with_capacity(strokes.len());
        let mut jobs = Vec::new();
        for item in strokes {
            if cache.budget > 0 && item.get("strokeBlock").is_some_and(Value::is_string) {
                let block = match Block::deserialize(item) {
                    Ok(block) => block,
                    Err(error) => {
                        cache.flush(&mut jobs, &mut result)?;
                        return Err(error.into());
                    }
                };
                cache.prepare::<T>(block, &mut jobs);
                if jobs.len() == BATCH {
                    cache.flush(&mut jobs, &mut result)?;
                }
                continue;
            }
            cache.flush(&mut jobs, &mut result)?;
            if cache.links && item.get("strokeBlock").is_some_and(Value::is_object) {
                let entry = cache
                    .entries
                    .get(&linked_key(item, T::TARGET).ok_or(MISS)?)
                    .ok_or(MISS)?;
                T::append(&entry.paths, &mut result)?;
            } else if item.get("strokeBlock").is_some() {
                let block = Block::deserialize(item)?;
                result.extend(block.read::<T::Source>()?.into_iter().map(T::from));
            } else {
                result.push(T::from(T::Source::deserialize(item)?));
            }
        }
        cache.flush(&mut jobs, &mut result)?;
        Ok(result)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use flate2::{write::GzEncoder, Compression};
    use serde_json::json;
    use std::io::Write;

    fn brush(color: &str) -> Value {
        json!({"opacity":0.8, "radius":0.03,"hardness":0.8,
            "color":color, "erase":false,"stamps":[[0.3,0.4],[0.6,0.7,0.5]]})
    }

    fn packed(items: &[Value]) -> Value {
        let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
        gz.write_all(&serde_json::to_vec(items).unwrap()).unwrap();
        json!({"strokeBlock":STANDARD.encode(gz.finish().unwrap()),"count":items.len()})
    }

    fn first(items: &[Value]) -> Rc<Stroke> {
        let Edit::Stroke(s) = decode(items).unwrap().remove(0) else {
            panic!("expected a brush")
        };
        s
    }

    fn long_stroke(color: &str) -> Value {
        let mut stroke = brush(color);
        let samples: Vec<_> = (0..768)
            .map(|i| [i as f64 / 768., ((i * 53) % 769) as f64 / 769., 0.625])
            .collect();
        stroke["stamps"] = json!(samples);
        stroke["value"] = json!(0.25);
        stroke
    }

    #[test]
    fn cold_batches_match_serial_replay_and_reuse_paths_in_order() {
        let a = packed(&[long_stroke("#123456")]);
        let b = packed(&[long_stroke("#654321")]);
        let mut large = long_stroke("#ffffff");
        large["extra"] = json!("x".repeat(129 * 1024));
        let large = packed(&[large]);
        for block in [&a, &b, &large] {
            assert!((4096..=128 * 1024).contains(&block["strokeBlock"].as_str().unwrap().len()));
        }
        let mut items = vec![a.clone(), b.clone(), a.clone(), large];
        items.extend(vec![b; 6]);
        items.push(brush("#998877"));
        items.push(a);
        set_preview_cache_limit(0);
        let serial = decode(&items).unwrap();
        set_preview_cache_limit(32 << 20);
        let cached = decode(&items).unwrap();
        assert_eq!(cached.len(), items.len());
        for (a, b) in serial.iter().zip(&cached) {
            let (Edit::Stroke(a), Edit::Stroke(b)) = (a, b) else {
                panic!("expected a brush")
            };
            assert_eq!(a.color, b.color);
            assert_eq!(
                a.geometry.brush_path().unwrap().stamps,
                b.geometry.brush_path().unwrap().stamps
            );
        }
        let loaded = first(&items);
        for index in [0, 2, 11] {
            let Edit::Stroke(s) = &cached[index] else {
                panic!()
            };
            assert!(Rc::ptr_eq(s, &loaded));
        }
        let usage = set_preview_cache_limit(32 << 20);
        assert!(usage > 0);
        let masks = decode_mask(&items[..3]).unwrap();
        assert!(Rc::ptr_eq(&masks[0], &masks[2]));
        assert_eq!(masks[1].value, 0.25);
        assert!(set_preview_cache_limit(32 << 20) > usage);
        assert_eq!(set_preview_cache_limit(0), 0);
    }

    #[test]
    fn batches_do_not_reorder_errors_or_cache_invalid_paths() {
        let good = packed(&[long_stroke("#123456")]);
        let mut invalid = long_stroke("#abcdef");
        invalid["strokeBlock"] = json!("nested");
        let nested = packed(&[invalid]);
        let bad_count = json!({"strokeBlock":"bad","count":"bad"});
        let items = [good.clone(), nested, bad_count];
        set_preview_cache_limit(0);
        let error = decode(&items).err().unwrap().to_string();
        set_preview_cache_limit(32 << 20);
        assert_eq!(decode(&items).err().unwrap().to_string(), error);
        let usage = set_preview_cache_limit(32 << 20);
        assert!(usage > 0);
        first(&[good]);
        assert_eq!(set_preview_cache_limit(32 << 20), usage);
        set_preview_cache_limit(0);
    }

    #[test]
    fn masks_share_the_budget_but_not_ink_paths_or_inverted_values() {
        let mut mark = brush("#abcdef");
        mark["value"] = json!(0.25);
        mark["maskWarpIndex"] = json!(2);
        let mut item = packed(&[mark]);
        let mask = |v: &Value| decode_mask(std::slice::from_ref(v)).unwrap().remove(0);
        set_preview_cache_limit(1 << 20);
        let original = mask(&item);
        assert_eq!(original.mask_warp_index, 2);
        assert_eq!(original.value, 0.25);
        assert!(Rc::ptr_eq(&original, &mask(&item)));
        let one = set_preview_cache_limit(1 << 20);
        assert!(one > 0);
        let ink = first(std::slice::from_ref(&item));
        assert_eq!(ink.color, "#abcdef");
        assert!(set_preview_cache_limit(1 << 20) > one);
        item["inverted"] = json!(true);
        assert_eq!(mask(&item).value, 0.75);
        item["inverted"] = json!(false);
        assert!(Rc::ptr_eq(&original, &mask(&item)));
        let digest = Sha256::digest(item["strokeBlock"].as_str().unwrap().as_bytes());
        let mut reference = item.clone();
        reference["strokeBlock"] =
            json!({"sha256":digest.iter().map(|b| format!("{b:02x}")).collect::<String>()});
        let drawing = |v: &Value| {
            serde_json::from_value::<DocumentInput>(json!({
                "assets":{},"imageDocumentId":"doc",
                "paint":{"imageDocuments":{"doc":{"layers":[{"kind":"group","maskStrokes":[v]}]}}}
            }))
            .unwrap()
        };
        assert!(decode_mask(std::slice::from_ref(&reference)).is_err());
        {
            let _guard = preview_links(&drawing(&reference)).unwrap();
            assert!(Rc::ptr_eq(&original, &mask(&reference)));
        }
        assert_eq!(set_preview_cache_limit(0), 0);
        assert!(!Rc::ptr_eq(&original, &mask(&item)));
        assert!(preview_links(&drawing(&reference)).is_err());
    }

    #[test]
    fn only_verified_unchanged_blocks_survive_a_new_dab_and_undo() {
        let block = packed(&[brush("#fffaaa"), brush("#000111")]);
        let changed = packed(&[brush("#00ffaa"), brush("#000111")]);
        set_preview_cache_limit(1 << 20);
        let original = first(std::slice::from_ref(&block));
        let usage = set_preview_cache_limit(1 << 20);
        assert!(usage > size_of::<Stroke>() * 2 && usage <= 1 << 19);
        let appended = [block.clone(), brush("#445577")];
        let edits = decode(&appended).unwrap();
        assert_eq!(edits.len(), 3);
        assert!(Rc::ptr_eq(&original, &first(&appended)));
        assert_eq!(first(&[changed]).color, "#00ffaa");
        assert!(Rc::ptr_eq(&original, &first(std::slice::from_ref(&block))));
        for (key, value) in [
            ("count", json!(1)),
            ("inverted", json!(true)),
            ("strokeBlock", json!("bad")),
        ] {
            let mut invalid = block.clone();
            invalid[key] = value;
            assert!(decode(&[invalid]).is_err());
        }
        assert_eq!(set_preview_cache_limit((usage - 1) as u64), 0);
        assert!(!Rc::ptr_eq(&original, &first(std::slice::from_ref(&block))));
        assert_eq!(set_preview_cache_limit(1 << 20), 0);
        let again = first(std::slice::from_ref(&block));
        assert_eq!(set_preview_cache_limit(0), 0);
        assert!(!Rc::ptr_eq(&again, &first(&[block])));
    }

    #[test]
    fn partial_selection_and_clear_records_are_replayed_without_retention() {
        let mut stroke = brush("#8899cc");
        stroke["polygon"] = json!([[0., 0.], [0.5, 0.], [1., 1.]]);
        let block = packed(&[stroke, json!({"clearUV":[0.,0.,1.,1.]})]);
        set_preview_cache_limit(1 << 20);
        assert!(matches!(decode(&[block]).unwrap()[1], Edit::Clear(_)));
        assert_eq!(set_preview_cache_limit(1 << 20), 0);
        set_preview_cache_limit(0);
    }
    #[test]
    fn export_paths_end_at_the_outer_scope_even_on_error() {
        let item = packed(&[brush("#123456")]);
        let items = std::slice::from_ref(&item);
        set_preview_cache_limit(0);
        let mut during = None;
        let failed = (|| -> Result<()> {
            let _outer = export_paths();
            let saved = first(items);
            {
                let _nested = export_paths();
                assert!(Rc::ptr_eq(&saved, &first(items)));
            }
            assert!(Rc::ptr_eq(&saved, &first(items)));
            during = Some(saved);
            decode(&[json!({"strokeBlock":"bad","count":1})])?;
            Ok(())
        })();
        assert!(failed.is_err());
        assert!(!Rc::ptr_eq(&during.unwrap(), &first(items)));
        assert_eq!(set_preview_cache_limit(1 << 20), 0);
        let preview = first(items);
        {
            let _nested = export_paths();
            assert!(Rc::ptr_eq(&preview, &first(items)));
        }
        assert!(Rc::ptr_eq(&preview, &first(items)));
        set_preview_cache_limit(0);
    }

    #[test]
    fn references_are_scoped_to_a_single_verified_preview() {
        let mut reference = packed(&[brush("#ff2233")]);
        set_preview_cache_limit(1 << 20);
        let loaded = first(std::slice::from_ref(&reference));
        let digest = Sha256::digest(reference["strokeBlock"].as_str().unwrap().as_bytes());
        reference["strokeBlock"] =
            json!({"sha256": digest.iter().map(|b| format!("{b:02x}")).collect::<String>()});
        let drawing = |item: &Value| {
            serde_json::from_value::<DocumentInput>(json!({
                "assets":{},"imageDocumentId":"ink",
                "paint":{"imageDocuments":{"ink":{"layers":[{"kind":"pixel","strokes":[item]}]}}}
            }))
            .unwrap()
        };
        let request = drawing(&reference);
        let refs = std::slice::from_ref(&reference);
        assert!(decode(refs).is_err());
        {
            let _guard = preview_links(&request).unwrap();
            assert!(Rc::ptr_eq(&first(refs), &loaded));
        }
        assert!(decode(refs).is_err());
        for (key, value) in [
            ("count", json!(2)),
            ("inverted", json!(true)),
            ("strokeBlock", json!({"sha256":"0".repeat(64)})),
        ] {
            let mut wrong = reference.clone();
            wrong[key] = value;
            assert!(preview_links(&drawing(&wrong)).is_err());
        }
        set_preview_cache_limit(0);
        assert!(preview_links(&request).is_err());
    }
}
