//! Raster inputs from the editable document compositor.
use super::Result;
use crate::drawing_scratch::temporary_file;
use crate::document_raster;
use crate::icc::profile_bytes;
use crate::icc_pixels::with_rgba_conversion;
use crate::sampling::{DocumentSamples, sample_material_document};
use indexmap::IndexMap;
use memmap2::{Mmap, MmapOptions};
use std::{
    collections::HashMap,
    fs::File,
    io::Write,
    path::PathBuf,
    sync::Arc,
};

#[derive(Clone)]
struct RasterEntry {
    size: [usize; 2],
    space: String,
    file: Option<Arc<File>>,
}

#[derive(Default)]
pub(super) struct DocumentRasters {
    scratch: Option<PathBuf>,
    entries: HashMap<String, RasterEntry>,
    rasters: HashMap<(String, bool), Arc<RasterPixels>>,
}

pub(super) struct PreviewDocument {
    document: serde_json::Value,
    resolution: usize,
    entry: RasterEntry,
    pixels: Arc<RasterPixels>,
}

enum RasterPixels {
    Mapped(Mmap),
    Memory(Vec<[u8; 4]>),
}

impl RasterPixels {
    fn pixels(&self) -> &[[u8; 4]] {
        match self {
            Self::Mapped(pixels) => pixels.as_chunks::<4>().0,
            Self::Memory(pixels) => pixels,
        }
    }
}

impl DocumentRasters {
    pub(super) fn baking(scratch: PathBuf) -> Self {
        Self {
            scratch: Some(scratch),
            ..Self::default()
        }
    }

    pub(super) fn image(&mut self, id: &str, color: bool) -> Result<DocumentImage> {
        let entry = &self.entries[id];
        let convert = color && !matches!(entry.space.as_str(), "srgb" | "linear");
        let key = (id.to_owned(), convert);
        let width = entry.size[0];
        if !self.rasters.contains_key(&key) {
            let raster = if let Some(file) = entry.file.as_deref() {
                // The bake is the only owner of the scratch file. Its contents
                // are complete before mapping and remain immutable until drop.
                if convert {
                    let mut pixels = unsafe { MmapOptions::new().map_copy(file)? };
                    convert_profile(&entry.space, width, pixels.as_chunks_mut::<4>().0)?;
                    RasterPixels::Mapped(pixels.make_read_only()?)
                } else {
                    RasterPixels::Mapped(unsafe { MmapOptions::new().map(file)? })
                }
            } else {
                let mut pixels = self.rasters[&(id.to_owned(), false)].pixels().to_vec();
                convert_profile(&entry.space, width, &mut pixels)?;
                RasterPixels::Memory(pixels)
            };
            self.rasters.insert(key.clone(), Arc::new(raster));
        }
        Ok(DocumentImage {
            pixels: Arc::clone(&self.rasters[&key]),
            size: entry.size,
            srgb: color && entry.space != "linear",
        })
    }

    pub(super) fn prepare(
        &mut self,
        id: &str,
        paint: &HashMap<String, serde_json::Value>,
        assets: &IndexMap<String, PathBuf>,
        resolution: usize,
        preview: Option<&mut Option<PreviewDocument>>,
    ) -> Result<()> {
        if self.entries.contains_key(id) {
            return Ok(());
        }
        let document = paint.get(id).ok_or("缺少材质引用的图像文档")?;
        let preview = preview.filter(|_| {
            document["layers"]
                .as_array()
                .is_some_and(|layers| layers.iter().all(|layer| layer["embedded"].is_null()))
        });
        if let Some(last) = preview
            .as_ref()
            .and_then(|cache| cache.as_ref())
            .filter(|last| last.resolution == resolution && last.document == *document)
        {
            self.entries.insert(id.to_owned(), last.entry.clone());
            self.rasters
                .insert((id.to_owned(), false), Arc::clone(&last.pixels));
            return Ok(());
        }
        if self.scratch.is_some() && self.entries.is_empty() {
            println!("material-documents");
        }
        let raster = document_raster::texture(id, paint, assets, resolution)?;
        let space = document["colorSpace"]
            .as_str()
            .ok_or("图像文档缺少颜色空间")?;
        let mut entry = RasterEntry {
            size: raster.size,
            space: space.to_owned(),
            file: None,
        };
        if let Some(scratch) = &self.scratch {
            let mut file = temporary_file(scratch)?;
            file.write_all(raster.pixels.as_flattened())?;
            entry.file = Some(Arc::new(file));
            self.entries.insert(id.to_owned(), entry);
            return Ok(());
        }
        let pixels = Arc::new(RasterPixels::Memory(raster.pixels));
        if let Some(last) = preview {
            *last = Some(PreviewDocument {
                document: document.clone(),
                resolution,
                entry: entry.clone(),
                pixels: Arc::clone(&pixels),
            });
        }
        self.entries.insert(id.to_owned(), entry);
        self.rasters.insert((id.to_owned(), false), pixels);
        Ok(())
    }
}

fn convert_profile(space: &str, width: usize, pixels: &mut [[u8; 4]]) -> Result<()> {
    with_rgba_conversion(profile_bytes(space)?, profile_bytes("srgb")?, width, |apply| {
        for row in pixels.chunks_exact_mut(width) {
            apply(row);
        }
    })?;
    Ok(())
}

pub(super) struct DocumentImage {
    pixels: Arc<RasterPixels>,
    size: [usize; 2],
    srgb: bool,
}

impl DocumentImage {
    pub(super) fn sample<const C: usize>(
        &self,
        uv: &[[f64; 2]],
        repeat: bool,
        flip_v: bool,
    ) -> Result<DocumentSamples<C>> {
        sample_material_document(
            self.pixels.pixels(),
            self.size,
            uv,
            repeat,
            self.srgb,
            flip_v,
        )
        .ok_or_else(|| "图像文档采样坐标无效".into())
    }
}
