//! Original-size CLI preview of a registered material before its first edit.
use super::{
    unit, with_registered_resources, Document, Material, Named, Result, Transform, MAP_SIDE,
};
use crate::glb_image::checked_size;
use std::collections::{BTreeMap, HashMap};
use std::io::Cursor;
use std::path::Path;

impl Transform {
    pub(super) fn identity(&self) -> bool {
        self.offset == [0.0; 2] && self.scale == unit() && self.rotation == 0.0
    }
}

pub(super) fn converted_size(transform: &Transform, size: [usize; 2]) -> [usize; 2] {
    let largest = size[0].max(size[1]);
    if !transform.identity() {
        [MAP_SIDE; 2]
    } else if largest <= MAP_SIDE {
        size
    } else {
        size.map(|v| {
            ((v * MAP_SIDE) as f64 / largest as f64)
                .round_ties_even()
                .max(1.0) as usize
        })
    }
}

fn image_header(data: &[u8]) -> Option<[usize; 2]> {
    let (width, height) = if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        png::Decoder::new(Cursor::new(data))
            .read_header_info()
            .ok()?
            .size()
    } else if data.starts_with(&[0xff, 0xd8]) {
        let mut decoder = jpeg_decoder::Decoder::new(data);
        decoder.read_info().ok()?;
        let info = decoder.info()?;
        (info.width.into(), info.height.into())
    } else {
        image_webp::WebPDecoder::new(Cursor::new(data))
            .ok()?
            .dimensions()
    };
    checked_size(width, height).ok()
}

/// Read only bounded image prefixes. Derive sizes with the same UV transform
/// and long-edge limits as the GLB importer. If the header is inconclusive
/// the CLI still previews the material and reports its usual size fallback.
pub fn embedded_map_sizes<'a>(
    model: &Path,
    digest: &str,
    names: &[&'a str],
) -> Result<BTreeMap<&'a str, [u32; 2]>> {
    if !crate::file_hash::valid_sha256(digest) || crate::file_hash::file_sha256(model)? != digest {
        return Err("源模型已经变化，请重新载入后再预览".into());
    }
    with_registered_resources(model, |metadata, _, binary| {
        let doc: Document<'_> = serde_json::from_slice(metadata)?;
        let mut materials = HashMap::new();
        for &raw in &doc.materials {
            let Ok(Named { name: Some(name) }) = serde_json::from_str(raw.get()) else {
                continue;
            };
            materials
                .entry(name)
                .and_modify(|v| *v = None)
                .or_insert(Some(raw));
        }
        let mut sizes = BTreeMap::new();
        let mut headers = HashMap::new();
        for &name in names {
            let Some(Some(raw)) = materials.get(name) else {
                continue;
            };
            let material: Material = serde_json::from_str(raw.get())?;
            let pbr = &material.pbr_metallic_roughness;
            // Keep the same channel precedence as original_size. Non-UV0 maps
            // remain in the GLB and are never put in the editable stack.
            let info = [
                pbr.base_color_texture.as_ref(),
                material.normal_texture.as_ref(),
                pbr.metallic_roughness_texture.as_ref(),
                material.occlusion_texture.as_ref(),
                material.paint_emission().map(|(info, _)| info),
            ]
            .into_iter()
            .flatten()
            .find(|i| {
                i.extensions
                    .transform
                    .as_ref()
                    .and_then(|t| t.tex_coord)
                    .unwrap_or(i.tex_coord)
                    == 0
            });
            let Some(info) = info else { continue };
            let texture = doc.textures.get(info.index).ok_or(super::REF_ERROR)?;
            let range = doc.image_range(texture)?;
            if range.end > binary.size() || range.is_empty() {
                return Err(super::REF_ERROR.into());
            }
            let size = headers.entry(range.clone()).or_insert_with(|| {
                let end = range.start + range.len().min(64);
                let prefix = binary.read_image(range.start..end).ok()?;
                if end == range.end || prefix.starts_with(b"\x89PNG") {
                    return image_header(&prefix);
                }
                let end = range.start + range.len().min(256 * 1024);
                image_header(&binary.read_image(range.start..end).ok()?)
            });
            if let Some(size) = *size {
                let transform = info.extensions.transform.as_ref();
                let mapped = converted_size(transform.unwrap_or(&Transform::default()), size);
                sizes.insert(name, mapped.map(|v| v as u32));
            }
        }
        Ok(sizes)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn size_rules_match_import_for_mapped_and_transformed_images() {
        let mut transform = Transform::default();
        assert_eq!(converted_size(&transform, [80, 40]), [80, 40]);
        assert_eq!(converted_size(&transform, [4095, 8192]), [2048, 4096]);
        assert_eq!(converted_size(&transform, [8192, 1]), [4096, 1]);
        transform.rotation = 0.5;
        assert_eq!(converted_size(&transform, [80, 40]), [4096, 4096]);
    }

    #[test]
    fn truncated_prefixes_cannot_set_an_output_size() {
        for bytes in [b"\x89PNG\r\n\x1a\n".as_slice(), b"\xff\xd8", b"RIFF"] {
            assert!(image_header(bytes).is_none());
        }
    }
}
