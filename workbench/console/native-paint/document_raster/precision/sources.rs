//! A tile can re-use packed rows across columns and overlapping layer effects.
//! Multiple layers with the same PNG share one decoder, even after transforms.
use super::*;
use crate::document_png::strips::Source;
use std::cell::RefCell;
use std::collections::hash_map::Entry;

pub(in crate::document_raster) enum CachedImage {
    Rows(RefCell<Source>),
    Legacy([usize; 2], Vec<Pixel>),
}
pub(in crate::document_raster) type Cache = HashMap<String, CachedImage>;

pub(super) fn prepare(
    sources: &[&Value],
    assets: &IndexMap<String, PathBuf>,
    space: &str,
    res: usize,
    side: usize,
) -> Result<Option<Cache>> {
    let mut plan = HashMap::new();
    for &layer in sources {
        let asset = layer["asset"].as_str().ok_or("图像素材缺失")?;
        let authored = !layer["text"].is_null() || layer["writeChannel"].is_string();
        let [_, y, scale, rotation, _, stretch] = Placement::deserialize(layer)?.values();
        let forward = (rotation == 0. && scale * stretch > 0.).then_some([y, scale, stretch]);
        match plan.entry(asset) {
            Entry::Vacant(e) => {
                e.insert((authored, forward));
            }
            Entry::Occupied(mut e) => {
                let (other, pos) = e.get_mut();
                if *other != authored {
                    return Ok(None);
                }
                if *pos != forward {
                    *pos = None;
                }
            }
        }
    }
    // Keep descriptors bounded even for large imported layer stacks.
    if plan.len() > 64 {
        return Ok(None);
    }
    let budget = (96 << 20) / plan.len().max(1);
    let mut cache = Cache::new();
    for (asset, (authored, forward)) in plan {
        let path = assets.get(asset).ok_or("图像素材缺失")?;
        let span = forward.map(|[_, scale, stretch]| side as f64 / res as f64 / scale / stretch);
        let image = match Source::open(path, space, authored, span, budget)? {
            Some(s) => CachedImage::Rows(RefCell::new(s)),
            None if sources.len() == 1 => {
                let (size, pixels) = document_raster_plane(path, space, authored, None)?;
                CachedImage::Legacy(size, pixels)
            }
            None => return Ok(None),
        };
        cache.insert(asset.to_owned(), image);
    }
    Ok(Some(cache))
}
pub(super) fn finish(cache: Cache) -> Result<()> {
    for image in cache.into_values() {
        if let CachedImage::Rows(rows) = image {
            rows.into_inner().finish()?;
        }
    }
    Ok(())
}
