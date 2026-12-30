//! Resolve embedded documents at their saved instance dimensions.

use super::{rasterize, render, OutputFrame, Raster, Result};
use crate::bicubic_resize::bicubic_rgba_rows;
use crate::color_pixels::{working_decode_table, DecodeRgba, LINEAR_BYTES};
use crate::document_dimensions::EDITING_SIDE;
use crate::drawing_scratch::Pixel;
use crate::icc::profile_bytes;
use crate::icc_pixels::convert_rgba_in_place;
use crate::transfer::gray_space;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::rc::Rc;

#[derive(Clone, Copy, Deserialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Instance<'a> {
    document_id: &'a str,
    width: usize,
    height: usize,
}

pub(super) struct PlacedRaster {
    pub(super) size: [usize; 2],
    pub(super) pixels: Vec<Pixel>,
}

pub(super) type PlacedSources<'a> = HashMap<Instance<'a>, Rc<PlacedRaster>>;

pub(super) struct Renderer<'a> {
    pub(super) assets: &'a IndexMap<String, PathBuf>,
    documents: &'a HashMap<String, Value>,
    uses: HashMap<&'a str, usize>,
    shared: HashMap<&'a str, Rc<Raster>>,
    native: HashMap<&'a str, Rc<PlacedRaster>>,
    preview: bool,
}

impl<'a> Renderer<'a> {
    pub(super) fn new(
        documents: &'a HashMap<String, Value>,
        assets: &'a IndexMap<String, PathBuf>,
    ) -> Self {
        Self {
            assets,
            documents,
            uses: HashMap::new(),
            shared: HashMap::new(),
            native: HashMap::new(),
            preview: false,
        }
    }

    pub(super) fn texture(&mut self, id: &'a str, limit: usize) -> Result<Raster> {
        let document = self.prepare_document(id)?;
        self.preview = true;
        rasterize(self, document, limit)
    }

    pub(super) fn render<T>(
        &mut self,
        id: &'a str,
        frame: OutputFrame,
        finish: impl FnOnce(&[Pixel], usize, &crate::bicubic_resize::PreviewFrame, &str) -> Result<T>,
    ) -> Result<T> {
        let document = self.prepare_document(id)?;
        self.preview = matches!(frame, OutputFrame::Preview { .. } | OutputFrame::Grid(_) | OutputFrame::Texture(_));
        render(self, document, frame, finish)
    }

    pub(super) fn prepare_document(&mut self, id: &'a str) -> Result<&'a Value> {
        self.plan(id, &mut HashSet::new())?;
        self.document(id)
    }

    fn document(&self, id: &str) -> Result<&'a Value> {
        self.documents
            .get(id)
            .ok_or_else(|| format!("缺少内嵌图像文档：{id}").into())
    }

    fn plan(&mut self, id: &'a str, visiting: &mut HashSet<&'a str>) -> Result<()> {
        if !visiting.insert(id) {
            return Err(format!("内嵌图像文档存在循环引用：{id}").into());
        }
        let uses = self.uses.entry(id).or_default();
        *uses += 1;
        if *uses == 1 {
            for layer in layers(self.document(id)?)? {
                if let Some(instance) = instance(layer)? {
                    self.plan(instance.document_id, visiting)?;
                }
            }
        }
        visiting.remove(id);
        Ok(())
    }

    pub(super) fn prepare_visible(
        &mut self,
        layers: &'a [Value],
        prepared: &[crate::document_stack::Layer<'_>],
        space: &str,
    ) -> Result<PlacedSources<'a>> {
        if !layers.iter().any(|layer| !layer["embedded"].is_null()) {
            return Ok(HashMap::new());
        }
        let drawn = crate::document_stack::drawn_layers(prepared);
        self.prepare(drawn.map(|index| &layers[index]), space)
    }

    pub(super) fn prepare(
        &mut self,
        layers: impl IntoIterator<Item = &'a Value>,
        space: &str,
    ) -> Result<PlacedSources<'a>> {
        let mut sources = HashMap::new();
        for layer in layers {
            if let Some(instance) = instance(layer)? {
                if let std::collections::hash_map::Entry::Vacant(entry) = sources.entry(instance) {
                    entry.insert(self.place(instance, space)?);
                }
            }
        }
        Ok(sources)
    }

    fn place(&mut self, instance: Instance<'a>, target: &str) -> Result<Rc<PlacedRaster>> {
        let id = instance.document_id;
        let document = self.document(id)?;
        let space = document["colorSpace"]
            .as_str()
            .ok_or("内嵌图像文档缺少颜色空间")?;
        let size = [instance.width, instance.height];
        let original_size = document["width"] == size[0] && document["height"] == size[1];
        if space == target && original_size && (!self.preview || size[0].max(size[1]) <= EDITING_SIDE)
            && (document["bitDepth"] == 16 || size[0].max(size[1]) > EDITING_SIDE)
        {
            if let Some(cached) = self.native.get(id) {
                return Ok(Rc::clone(cached));
            }
            let frame = if let Some(source) = unchanged_link(document, size)? {
                self.place(source, target)?
            } else {
                let pixels = super::precision::placed(self, document)?;
                Rc::new(PlacedRaster { size, pixels })
            };
            if self.uses[id] > 1 {
                self.native.insert(id, Rc::clone(&frame));
            }
            return Ok(frame);
        }
        let frame = if let Some(cached) = self.shared.get(id) {
            Rc::clone(cached)
        } else {
            let frame = Rc::new(rasterize(self, document, EDITING_SIDE)?);
            if self.uses[id] > 1 {
                self.shared.insert(id, Rc::clone(&frame));
            }
            frame
        };
        // A reduced preview can sample the 4K proxy directly. Placement
        // depends on the aspect ratio, so keep the saved extent if rounding
        // a non-square source has changed that ratio.
        let size = if self.preview && original_size && size[0] * frame.size[1] == size[1] * frame.size[0] {
            frame.size
        } else {
            size
        };
        let mut pixels = if frame.size == size {
            Cow::Borrowed(frame.pixels.as_slice())
        } else {
            let [width, height] = frame.size;
            Cow::Owned(bicubic_rgba_rows(
                |y, row| row.copy_from_slice(&frame.pixels[y * width..][..width]),
                frame.size,
                size,
                [0.0, 0.0, width as f32, height as f32],
            ))
        };
        // Keep the legacy linear/sRGB working values directly. Other spaces
        // convert after sizing so ICC conversion sees the same straight bytes.
        let basic = |name| matches!(name, "linear" | "srgb");
        fn profile(name: &str) -> &str {
            if name == "linear" {
                "linear-srgb"
            } else {
                name
            }
        }
        let transfer = if space != target && !(basic(space) && basic(target)) {
            let destination = profile(target);
            let source = profile_bytes(profile(space))?;
            let target = profile_bytes(destination)?;
            if source != target {
                convert_rgba_in_place(pixels.to_mut(), source, target)?;
            }
            destination
        } else {
            space
        };
        let colors = working_decode_table(transfer);
        let decode = DecodeRgba {
            color: &colors,
            alpha: &LINEAR_BYTES,
        };
        let pixels = if gray_space(transfer) {
            pixels
                .iter()
                .map(|&pixel| decode.pixel::<true>(pixel))
                .collect()
        } else {
            pixels
                .iter()
                .map(|&pixel| decode.pixel::<false>(pixel))
                .collect()
        };
        Ok(Rc::new(PlacedRaster { size, pixels }))
    }
}

// A board containing just an untouched, full-size link can share the
// premultiplied samples. Additional layer fields (including future effects)
// must take the ordinary composition path.
fn unchanged_link(document: &Value, size: [usize; 2]) -> Result<Option<Instance<'_>>> {
    let [layer] = layers(document)? else { return Ok(None) };
    let Some(source) = instance(layer)? else { return Ok(None) };
    if [source.width, source.height] != size || !document["frame"].is_null()
        || layer["kind"] != "image" || layer["visible"] != true || layer["maskEnabled"] != false
        || layer["blend"] != "normal" || layer["opacity"].as_f64() != Some(1.)
        || layer["rotation"].as_f64() != Some(0.)
        || !layer.as_object().is_some_and(|m| m.keys().all(|key| matches!(key.as_str(),
            "id" | "name" | "locked" | "kind" | "visible" | "maskEnabled" | "maskBase" | "blend"
            | "opacity" | "rotation" | "scale" | "stretch" | "x" | "y" | "embedded")))
    {
        return Ok(None);
    }
    let [w, h] = size.map(|v| v as f64);
    let [x, y, fw, fh] = crate::document_dimensions::default_frame(w, h);
    let grid = EDITING_SIDE as f64;
    let same = layer["scale"].as_f64() == Some(w.max(h) / grid)
        && layer["x"].as_f64() == Some((x + fw * 0.5) / grid)
        && layer["y"].as_f64() == Some((y + fh * 0.5) / grid)
        && layer["stretch"][0].as_f64() == Some(fw / w)
        && layer["stretch"][1].as_f64() == Some(fh / h);
    Ok(same.then_some(source))
}

pub(super) fn layers(document: &Value) -> Result<&[Value]> {
    document["layers"]
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| "图像文档缺少图层列表".into())
}

pub(super) fn instance(layer: &Value) -> Result<Option<Instance<'_>>> {
    Ok(Option::<Instance<'_>>::deserialize(&layer["embedded"])?)
}
