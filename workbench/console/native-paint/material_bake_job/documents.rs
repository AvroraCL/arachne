//! Raster inputs from the editable document compositor.
use super::{CHANNELS, Paint, Result};
use crate::document_raster;
use crate::icc::profile_bytes;
use crate::icc_pixels::with_rgba_conversion;
use crate::material_stack::{DRAW, plan_bake};
use crate::sampling::{DocumentSamples, sample_material_document};
use indexmap::{IndexMap, IndexSet};
use memmap2::{Mmap, MmapOptions};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::File,
    io::{BufReader, BufWriter, Write},
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Clone, Deserialize, Serialize)]
struct RasterEntry {
    width: usize,
    height: usize,
    space: String,
    file: String,
}

#[derive(Default, Deserialize, Serialize)]
struct Manifest {
    rasters: HashMap<String, RasterEntry>,
}

pub(super) fn stage(
    paint: Paint,
    assets: &IndexMap<String, PathBuf>,
    destination: &Path,
    resolution: usize,
) -> Result<()> {
    let planned = plan_bake(&paint.layers)?;
    let mut ids = IndexSet::new();
    for (layer, plan) in paint.layers.iter().zip(planned) {
        if plan.action == DRAW {
            for (channel, amount) in CHANNELS.iter().zip(plan.channels) {
                if let Some(id) = layer["documentMaps"][channel.name]
                    .as_str()
                    .filter(|_| amount > 0.0)
                {
                    ids.insert(id);
                }
            }
        }
    }
    let mut output = Manifest::default();
    for (index, id) in ids.into_iter().enumerate() {
        let document = paint
            .image_documents
            .get(id)
            .ok_or("缺少材质引用的图像文档")?;
        let raster = document_raster::texture(id, &paint.image_documents, assets, resolution)?;
        let [width, height] = raster.size;
        let file = format!("{index}.rgba");
        let mut writer = BufWriter::new(File::create(destination.with_file_name(&file))?);
        writer.write_all(raster.pixels.as_flattened())?;
        writer.flush()?;
        let space = document["colorSpace"]
            .as_str()
            .ok_or("图像文档缺少颜色空间")?
            .to_owned();
        output.rasters.insert(
            id.to_owned(),
            RasterEntry {
                width,
                height,
                space,
                file,
            },
        );
    }
    let mut file = BufWriter::new(File::create(destination)?);
    serde_json::to_writer(&mut file, &output)?;
    file.flush()?;
    Ok(())
}

pub(super) struct DocumentRasters {
    directory: PathBuf,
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
    pub(super) fn load(path: Option<&Path>) -> Result<Self> {
        let (directory, entries) = match path {
            Some(path) => {
                let manifest: Manifest =
                    serde_json::from_reader(BufReader::new(File::open(path)?))?;
                (
                    path.parent().ok_or("图像文档清单路径无效")?.to_owned(),
                    manifest.rasters,
                )
            }
            None => (PathBuf::new(), HashMap::new()),
        };
        Ok(Self {
            directory,
            entries,
            rasters: HashMap::new(),
        })
    }

    pub(super) fn image(&mut self, id: &str, color: bool) -> Result<DocumentImage> {
        let entry = self
            .entries
            .get(id)
            .ok_or_else(|| format!("缺少材质引用的图像文档像素：{id}"))?;
        let convert = color && !matches!(entry.space.as_str(), "srgb" | "linear");
        let key = (id.to_owned(), convert);
        let size = [entry.width, entry.height];
        let length = entry
            .width
            .checked_mul(entry.height)
            .and_then(|area| area.checked_mul(4))
            .filter(|&bytes| bytes != 0)
            .ok_or("图像文档像素尺寸无效")?;
        if !self.rasters.contains_key(&key) {
            if let Some(RasterPixels::Memory(raw)) =
                self.rasters.get(&(id.to_owned(), false)).map(Arc::as_ref)
            {
                let mut pixels = raw.clone();
                with_rgba_conversion(
                    profile_bytes(&entry.space)?,
                    profile_bytes("srgb")?,
                    entry.width,
                    |apply| {
                        for row in pixels.chunks_exact_mut(entry.width) {
                            apply(row);
                        }
                    },
                )?;
                self.rasters
                    .insert(key.clone(), Arc::new(RasterPixels::Memory(pixels)));
            } else {
                let file = File::open(self.directory.join(&entry.file))?;
                if file.metadata()?.len() != length as u64 {
                    return Err("图像文档像素缓冲区长度不正确".into());
                }
                // The job owns these private files. Preparation closes them before
                // mapping and the server removes them after the baker exits.
                let raster = if convert {
                    let mut pixels = unsafe { MmapOptions::new().map_copy(&file)? };
                    with_rgba_conversion(
                        profile_bytes(&entry.space)?,
                        profile_bytes("srgb")?,
                        entry.width,
                        |apply| {
                            for row in pixels.as_chunks_mut::<4>().0.chunks_exact_mut(entry.width) {
                                apply(row);
                            }
                        },
                    )?;
                    pixels.make_read_only()?
                } else {
                    unsafe { MmapOptions::new().map(&file)? }
                };
                self.rasters
                    .insert(key.clone(), Arc::new(RasterPixels::Mapped(raster)));
            }
        }
        Ok(DocumentImage {
            pixels: Arc::clone(&self.rasters[&key]),
            size,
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
        let raster = document_raster::texture(id, paint, assets, resolution)?;
        let [width, height] = raster.size;
        let space = document["colorSpace"]
            .as_str()
            .ok_or("图像文档缺少颜色空间")?;
        let entry = RasterEntry {
            width,
            height,
            space: space.to_owned(),
            file: String::new(),
        };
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
