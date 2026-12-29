use super::*;
use crate::icc;
use std::path::PathBuf;

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("arachne-psd-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn bitmap(path: &Path) -> Result<PixelData> {
    let mut reader = document_png::open_raster(path)?;
    let (width, height) = reader.info().size();
    let data = document_png::read_png_rgba(&mut reader, false)?.into_flattened();
    Ok(PixelData {
        width,
        height,
        data,
    })
}

fn rgba(w: u32, h: u32, color: [u8; 4]) -> PixelData {
    PixelData {
        width: w,
        height: h,
        data: color.repeat((w * h) as usize),
    }
}

#[test]
fn standalone_mask_matches_the_psd_channel_before_density() -> Result<()> {
    use crate::{document_export, feather_mask::Bitmap};
    use serde_json::json;
    let tmp = Scratch::new();
    let file = tmp.0.join("colored.png");
    let info = document_png::document_png_info(2, 2, png::ColorType::Rgba, 1, &[]);
    let pixels = [
        255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255,
    ];
    fs::write(
        &file,
        document_png::encode(info, false, |y| &pixels[y * 8..y * 8 + 8])?,
    )?;
    let mut request = json!({
        "imageDocumentId": "board", "maskLayerId": "hidden",
        "paint": {"imageDocuments": {"board": {
            "colorSpace":"srgb", "width":2, "height":2, "layers":[
                {"id":"hidden", "visible":false, "maskEnabled":false,
                 "maskRaster":{"asset":"a","rect":[2047./4096.,2047./4096.,2049./4096.,2049./4096.]}}
            ]
        }}},
        "assets":{"a":file}
    });
    let render = |input: &serde_json::Value| -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        document_export::write_document_export(input.to_string().as_bytes(), &mut bytes)?;
        let mut png = document_png::open_png(std::io::Cursor::new(bytes))?;
        assert_eq!(png.info().size(), (2, 2));
        assert_eq!(png.info().color_type, png::ColorType::Grayscale);
        Ok(document_png::read_png_pixels(&mut png, false, |p| [p[0]])?.into_flattened())
    };
    let mut layer = request["paint"]["imageDocuments"]["board"]["layers"][0].clone();
    for (channel, inverted, bytes) in [
        (None, false, [76, 75, 0, 255]),
        (Some("gray"), true, [179, 180, 255, 0]),
        (Some("alpha"), false, [255, 128, 0, 255]),
    ] {
        if let Some(name) = channel {
            layer["maskRaster"]["channel"] = json!(name);
        }
        layer["maskRaster"]["inverted"] = json!(inverted);
        request["paint"]["imageDocuments"]["board"]["layers"][0] = layer.clone();
        assert_eq!(render(&request)?, bytes);
        let mut png = document_png::open_raster(&file)?;
        assert_eq!(Bitmap::original(&mut png, &layer["maskRaster"])?, bytes);
    }
    request["paint"]["imageDocuments"]["board"]["layers"][0]["maskDensity"] = json!(0.5);
    assert_eq!(render(&request)?, [255, 192, 128, 255]);
    request["maskLayerId"] = json!("missing");
    assert!(render(&request).is_err());
    Ok(())
}

#[test]
fn preserves_group_order_clipping_icc_and_cropped_offsets() -> Result<()> {
    let tmp = Scratch::new();
    let dir = &tmp.0;
    let mut pixels = rgba(7, 4, [0; 4]);
    let index = 4 * (2 * 7 + 3);
    pixels.data[index..index + 4].copy_from_slice(&[31, 201, 180, 78]);
    let info = document_png::document_png_info(7, 4, png::ColorType::Rgba, 1, &[]);
    let png = document_png::encode(info, false, |y| &pixels.data[y * 28..(y + 1) * 28])?;
    fs::write(dir.join("merged.png"), png)?;
    let leaf = |name: &str, clipped: bool| Layer {
        editing: crate::layered::Editing {
            position_locked: true,
            locked: clipped,
            color_tag: Some("purple".to_owned()),
            ..Default::default()
        },
        keep_extent: clipped,
        srgb_blend: clipped,
        mask: None,
        name: name.into(),
        x: -2,
        y: 5,
        visible: !clipped,
        opacity: 0.6,
        clipped,
        blend: "screen".into(),
        file: Some("merged.png".into()),
        children: None,
    };
    let stack = Stack {
        bit_depth: 8,
        width: 7,
        height: 4,
        layers: vec![Layer {
            keep_extent: false,
            editing: crate::layered::Editing {
                locked: true,
                ..Default::default()
            },
            srgb_blend: false,
            mask: None,
            name: "标识 A".into(),
            visible: true,
            opacity: 1.0,
            blend: "passThrough".into(),
            clipped: false,
            x: 0,
            y: 0,
            file: None,
            children: Some(vec![leaf("底色", false), leaf("剪贴", true)]),
        }],
    };
    let out = dir.join("copy.psd");
    write(&stack, dir, &out, icc::profile_bytes("srgb")?)?;
    let bytes = fs::read(&out)?;
    assert_eq!(
        resources::metadata(&bytes)?.profile.as_deref(),
        Some(icc::profile_bytes("srgb")?)
    );
    let mut warnings = vec![];
    let result = read(&out, dir, &mut warnings)?;
    assert!(warnings.is_empty());
    let group = &result.layers[0];
    assert!(!group.srgb_blend);
    let children = group.children.as_ref().unwrap();
    assert!(group.editing.locked && !group.editing.position_locked);
    assert!(!children[0].editing.locked && children[0].editing.position_locked);
    assert!(children[1].editing.locked && children[1].editing.position_locked);
    assert_eq!(children[1].editing.color_tag.as_deref(), Some("purple"));
    assert!(!children[0].srgb_blend);
    assert!(children[1].srgb_blend);
    assert_eq!(
        (group.name.as_str(), group.blend.as_str()),
        ("标识 A", "passThrough")
    );
    let layers = group.children.as_ref().unwrap();
    assert_eq!(
        (layers[0].name.as_str(), layers[1].name.as_str()),
        ("底色", "剪贴")
    );
    assert!(!layers[1].visible && layers[1].clipped && layers[0].visible && !layers[0].clipped);
    assert_eq!(layers[1].blend, "screen");
    assert_eq!(layers[1].opacity, 0.6);
    assert_eq!((layers[0].x, layers[0].y), (1, 7));
    assert_eq!((layers[1].x, layers[1].y), (-2, 5));
    let whole = bitmap(&dir.join(layers[1].file.as_ref().unwrap()))?;
    assert_eq!((whole.width, whole.height), (7, 4));
    let sample = bitmap(&dir.join(layers[0].file.as_ref().unwrap()))?;
    assert_eq!((sample.width, sample.height), (1, 1));
    assert_eq!(sample.data, [31, 201, 180, 78]);
    Ok(())
}

#[test]
fn composite_is_an_explicit_choice_for_unsupported_layers() -> Result<()> {
    let temp = Scratch::new();
    let path = temp.0.join("incoming");
    let psd = Psd {
        width: 5.,
        height: 3.,
        image_data: Some(rgba(5, 3, [64, 135, 204, 153])),
        children: Some(vec![Source {
            blend_mode: Some(BlendMode::Dissolve),
            image_data: Some(rgba(5, 3, [0; 4])),
            ..Default::default()
        }]),
        ..Default::default()
    };
    let bytes = ag_psd::write_psd(
        &psd,
        &WriteOptions {
            no_background: Some(true),
            ..Default::default()
        },
    );
    fs::write(&path, &bytes)?;
    let reason = crate::layered::import(&temp.0, "psd", "srgb", false)?.unwrap();
    assert!(reason.contains("Dissolve"));
    assert!(!temp.0.join("result.json").exists());
    assert!(!temp.0.join("prepared").exists());
    let stack = open(&path, &temp.0, &mut vec![], true)?;
    assert_eq!(stack.layers.len(), 1);
    let mut bitmap =
        document_png::open_raster(&temp.0.join(stack.layers[0].file.as_ref().unwrap()))?;
    for px in document_png::read_png_rgba(&mut bitmap, false)? {
        assert_eq!(px[3], 153);
        for (c, want) in px.iter().zip([64, 135, 204]) {
            assert!(c.abs_diff(want) <= 2, "{px:?}");
        }
    }
    let (prefix, resources, tail) = resources::sections(&bytes)?;
    let mut disabled = prefix.to_vec();
    disabled.extend_from_slice(&((resources.len() + 18) as u32).to_be_bytes());
    disabled.extend_from_slice(resources);
    disabled.extend_from_slice(b"8BIM\x04\x21\0\0\0\0\0\x05\0\0\0\x01\0\0");
    disabled.extend_from_slice(tail);
    fs::write(&path, disabled)?;
    assert!(crate::layered::import(&temp.0, "psd", "srgb", false)
        .unwrap_err()
        .to_string()
        .contains("没有内嵌"));
    assert!(open(&path, &temp.0, &mut vec![], true)
        .unwrap_err()
        .to_string()
        .contains("未保存"));
    Ok(())
}

#[test]
fn composite_distinguishes_saved_selection_from_transparency_and_checks_zip() -> Result<()> {
    use flate2::{write::ZlibEncoder, Compression};
    let compress = |input: &[u8]| -> Result<Vec<u8>> {
        let mut out = ZlibEncoder::new(Vec::new(), Compression::fast());
        out.write_all(input)?;
        Ok(out.finish()?)
    };
    let psd = Psd {
        width: 3.,
        height: 2.,
        image_data: Some(rgba(3, 2, [1, 2, 3, 255])),
        ..Default::default()
    };
    let file = ag_psd::write_psd(&psd, &WriteOptions::default());
    let (_, _, mut tail) = resources::sections(&file)?;
    resources::section(&mut tail)?;
    let mut prefix = file[..file.len() - tail.len()].to_vec();
    prefix[13] = 4;
    for compression in [0u16, 2, 3] {
        for split in [true, false] {
            let mut data = prefix.clone();
            data.extend_from_slice(&compression.to_be_bytes());
            let mut all = Vec::new();
            for value in [32u8, 220, 64, 7] {
                let row = if compression == 3 {
                    [value, 5, 247]
                } else {
                    [value, value + 5, value - 4]
                };
                let plane = row.repeat(2);
                if compression == 0 {
                    data.extend_from_slice(&plane);
                } else if split {
                    data.extend_from_slice(&compress(&plane)?);
                } else {
                    all.extend_from_slice(&plane);
                }
            }
            if !all.is_empty() {
                data.extend_from_slice(&compress(&all)?);
            }
            let read = |document: &[u8]| {
                composite::Preview::locate(document, &Default::default())?
                    .decode(3, 2)?
                    .collect()
            };
            let pixels = read(&data)?;
            assert_eq!(
                pixels,
                [32, 220, 64, 255, 37, 225, 69, 255, 28, 216, 60, 255].repeat(2)
            );
            assert!(read(&data[..data.len() - 1]).is_err());
        }
    }
    Ok(())
}

#[test]
fn wide_psd_keeps_layer_and_group_mask_codes_and_transparent_compatibility_preview() -> Result<()> {
    let src = Scratch::new();
    let w = 513;
    let h = 3;
    let row: Vec<u8> = (0..w as u16)
        .flat_map(|x| [x + 0x37ff, 0x7777 - x, 32768, x + 49152])
        .flat_map(u16::to_be_bytes)
        .collect();
    let mask: Vec<u8> = (0..w as u16)
        .map(|x| x + 0x80ff)
        .flat_map(u16::to_be_bytes)
        .collect();
    for (name, color, pixels) in [
        ("merged.png", png::ColorType::Rgba, &row),
        ("mask.png", png::ColorType::Grayscale, &mask),
    ] {
        let mut info = document_png::document_png_info(w, h, color, 0, &[]);
        info.bit_depth = png::BitDepth::Sixteen;
        fs::write(
            src.0.join(name),
            document_png::encode(info, false, |_| pixels)?,
        )?;
    }
    let mut leaf = Layer::composite("merged.png".into());
    leaf.x = -2;
    leaf.y = 4;
    let mut group = Layer::composite(String::new());
    leaf.opacity = 0.5;
    group.opacity = 0.65;
    group.name = "编号组".into();
    group.x = 0;
    group.y = 0;
    group.file = None;
    group.mask = Some(Mask {
        file: "mask.png".into(),
        x: 9,
        y: -3,
        enabled: false,
        unlinked: true,
        base: 0.35,
        density: 0.375,
        feather: 1.5,
    });
    group.children = Some(vec![leaf]);
    let stack = Stack {
        width: w,
        height: h,
        bit_depth: 16,
        layers: vec![group],
    };
    let output = src.0.join("wide.psd");
    write(&stack, &src.0, &output, icc::profile_bytes("srgb")?)?;
    let bytes = fs::read(&output)?;
    assert_eq!(&bytes[22..26], &[0, 16, 0, 3]);
    assert!(bytes.windows(8).any(|word| word == b"8BIMLr16"));
    let preview = composite::Preview::locate(&bytes, &Default::default())?
        .decode(w, h)?
        .collect()?;
    for (a, b) in preview
        .as_chunks::<2>()
        .0
        .iter()
        .zip(row.repeat(h as usize).as_chunks::<2>().0)
    {
        assert!(u16::from_be_bytes(*a).abs_diff(u16::from_be_bytes(*b)) <= 1);
    }
    let copy = Scratch::new();
    let reopened = read(&output, &copy.0, &mut vec![])?;
    assert_eq!(reopened.bit_depth, 16);
    let group = &reopened.layers[0];
    let m = group.mask.as_ref().unwrap();
    assert_eq!(m.base, 0.35);
    assert_eq!(
        (m.x, m.y, m.enabled, m.unlinked, m.feather, m.density),
        (9, -3, false, true, 1.5, 0.375)
    );
    let leaf = &group.children.as_ref().unwrap()[0];
    assert_eq!((leaf.x, leaf.y), (-2, 4));
    assert_eq!((leaf.opacity, group.opacity), (0.5, 0.65));
    for (file, expected) in [(&m.file, &mask), (leaf.file.as_ref().unwrap(), &row)] {
        let mut png = document_png::open_raster(copy.0.join(file))?;
        assert_eq!(png.info().bit_depth, png::BitDepth::Sixteen);
        for _ in 0..h {
            assert_eq!(png.next_row()?.unwrap().data(), expected);
        }
    }
    Ok(())
}

#[test]
fn wide_layer_raw_rle_and_zip_predictor_keep_low_bits_and_reject_truncation() -> Result<()> {
    use ag_psd::psd::{ChannelId, ColorMode, Compression, LayerRawData, LayerRawDataChannel};
    use flate2::{write::ZlibEncoder, Compression as Level};
    let values = [0x12ffu16, 0x1303, 0x12fe, 0x8044, 0x8000, 0x7ff1];
    for method in [
        Compression::RawData,
        Compression::RleCompressed,
        Compression::ZipWithoutPrediction,
        Compression::ZipWithPrediction,
    ] {
        let channel = |id, delta: u16| -> Result<LayerRawDataChannel> {
            let samples = values.map(|v| v + delta);
            let mut data = Vec::new();
            if method == Compression::RleCompressed {
                data.extend_from_slice(&[0, 7, 0, 7]);
            }
            for row in samples.chunks_exact(3) {
                if method == Compression::RleCompressed {
                    data.push(5);
                }
                let mut previous = 0u16;
                for v in row {
                    let code = if method == Compression::ZipWithPrediction {
                        v.wrapping_sub(previous)
                    } else {
                        *v
                    };
                    data.extend_from_slice(&code.to_be_bytes());
                    previous = *v;
                }
            }
            if matches!(
                method,
                Compression::ZipWithPrediction | Compression::ZipWithoutPrediction
            ) {
                let mut z = ZlibEncoder::new(vec![], Level::fast());
                z.write_all(&data)?;
                data = z.finish()?;
            }
            Ok(LayerRawDataChannel {
                id,
                compression: method,
                data: Some(data),
            })
        };
        let mut source = Source {
            raw_data: Some(LayerRawData {
                bits_per_channel: 16.,
                large: false,
                color_mode: ColorMode::Rgb,
                channels: vec![
                    channel(ChannelId::Transparency, 3)?,
                    channel(ChannelId::Color0, 0)?,
                    channel(ChannelId::Color1, 1)?,
                    channel(ChannelId::Color2, 2)?,
                    channel(ChannelId::UserMask, 4)?,
                ],
            }),
            ..Default::default()
        };
        let data = |s: &Source| samples::Samples::layer(s, [3, 2], true)?.unwrap().collect();
        let expected: Vec<_> = values
            .iter()
            .flat_map(|&v| [v, v + 1, v + 2, v + 3])
            .flat_map(u16::to_be_bytes)
            .collect();
        assert_eq!(data(&source)?, expected);
        let temp = Scratch::new();
        let path = temp.0.join("mask.png");
        samples::mask(&source, [3, 2], true, 0, &path)?;
        let mut png = document_png::open_raster(&path)?;
        assert_eq!(
            png.output_color_type(),
            (png::ColorType::Grayscale, png::BitDepth::Sixteen)
        );
        assert_eq!(png.next_row()?.unwrap().data(), [0x13, 3, 0x13, 7, 0x13, 2]);
        source.raw_data.as_mut().unwrap().channels[1]
            .data
            .as_mut()
            .unwrap()
            .pop();
        assert!(data(&source).is_err(), "{method:?}");
    }
    Ok(())
}

#[test]
fn accepts_background_only_and_rejects_other_color_modes_and_truncation() -> Result<()> {
    let temp = Scratch::new();
    let path = temp.0.join("incoming");
    let psd = Psd {
        width: 3.,
        height: 2.,
        image_data: Some(rgba(3, 2, [25, 60, 70, 255])),
        ..Default::default()
    };
    let bytes = ag_psd::write_psd(&psd, &WriteOptions::default());
    fs::write(&path, &bytes)?;
    let mut warnings = Vec::new();
    let image = read(&path, &temp.0, &mut warnings)?;
    assert_eq!(image.layers.len(), 1);
    assert_eq!(image.layers[0].name, "背景");
    assert_eq!(warnings.len(), 1);
    let mut cmyk = bytes.clone();
    cmyk[25] = 4;
    fs::write(&path, cmyk)?;
    assert!(read(&path, &temp.0, &mut vec![])
        .unwrap_err()
        .to_string()
        .contains("RGB"));
    fs::write(&path, &bytes[..bytes.len().min(31)])?;
    assert!(read(&path, &temp.0, &mut vec![]).is_err());
    Ok(())
}

#[test]
fn validates_unknown_resource_padding_without_touching_image_bytes() -> Result<()> {
    // A common vendor resource not understood by the PSD layer parser.
    let mut bytes = vec![0; 30];
    bytes.extend_from_slice(&16u32.to_be_bytes());
    bytes.extend_from_slice(b"8BIM\x11\x11\x01N\0\0\0\x03abc\0");
    bytes.extend_from_slice(b"layers");
    let mut broken = bytes.clone();
    broken[45] = 127; // data length no longer fits inside the resource section
    assert!(resources::prepare(&mut broken).is_err());
    let (clean, metadata) = resources::prepare(&mut bytes)?;
    assert!(metadata.profile.is_none());
    assert_eq!(&clean[30..], b"\0\0\0\0layers");
    Ok(())
}

#[test]
fn raster_mask_uses_its_own_origin_default_and_density() -> Result<()> {
    let temp = Scratch::new();
    let mask = ag_psd::psd::LayerMaskData {
        top: Some(2.),
        left: Some(1.),
        default_color: Some(255.),
        user_mask_density: Some(1.),
        image_data: Some(rgba(1, 1, [0, 0, 0, 255])),
        ..Default::default()
    };
    let bottom = Source {
        left: Some(-1.),
        top: Some(2.),
        image_data: Some(rgba(4, 1, [12, 24, 36, 140])),
        additional_info: LayerAdditionalInfo {
            mask: Some(mask),
            ..Default::default()
        },
        ..Default::default()
    };
    let psd = Psd {
        width: 5.,
        height: 5.,
        children: Some(vec![bottom]),
        image_data: Some(rgba(5, 5, [0; 4])),
        ..Default::default()
    };
    let path = temp.0.join("incoming");
    fs::write(
        &path,
        ag_psd::write_psd(
            &psd,
            &WriteOptions {
                no_background: Some(true),
                ..Default::default()
            },
        ),
    )?;
    let mut warnings = vec![];
    let stack = read(&path, &temp.0, &mut warnings)?;
    let png = bitmap(&temp.0.join(stack.layers[0].file.as_ref().unwrap()))?;
    assert_eq!(
        png.data.chunks_exact(4).map(|p| p[3]).collect::<Vec<_>>(),
        [140, 140, 140, 140]
    );
    let mask = stack.layers[0].mask.as_ref().unwrap();
    assert_eq!((mask.x, mask.y, mask.base, mask.enabled), (1, 2, 1.0, true));
    assert_eq!(bitmap(&temp.0.join(&mask.file))?.data, [0, 0, 0, 255]);
    assert!(warnings.is_empty());
    Ok(())
}

#[test]
fn rejects_isolated_channel_writes_before_emitting_a_misleading_copy() {
    for format in ["psd", "ora"] {
        for channel in ["r", "g", "b", "a"] {
            let tmp = Scratch::new();
            let request = serde_json::json!({
               "imageDocumentId":"board","assets":{},
               "paint":{"imageDocuments":{"board":{
                   "width":16,"height":16,"colorSpace":"srgb",
                   "layers":[{"kind":"pixel","id":"ink","writeChannel":channel}]
               }}}
            });
            let bytes = serde_json::to_vec(&request).unwrap();
            let error = crate::layered::export(&tmp.0, format, bytes.as_slice()).unwrap_err();
            assert!(error.to_string().contains("通道"), "{error}");
            assert!(fs::read_dir(&tmp.0).unwrap().next().is_none());
        }
    }
}

#[test]
fn restricted_psd_channels_require_explicit_composite_consent() -> Result<()> {
    let temp = Scratch::new();
    let psd = Psd {
        width: 2.,
        height: 2.,
        image_data: Some(rgba(2, 2, [233, 117, 22, 255])),
        children: Some(vec![Source {
            image_data: Some(rgba(2, 2, [33, 117, 22, 255])),
            additional_info: LayerAdditionalInfo {
                channel_blending_restrictions: Some(vec![0.]),
                ..Default::default()
            },
            ..Default::default()
        }]),
        ..Default::default()
    };
    let bytes = ag_psd::write_psd(&psd, &WriteOptions::default());
    assert!(bytes.windows(8).any(|sig| sig == b"8BIMbrst"));
    fs::write(temp.0.join("incoming"), bytes)?;
    let reason = crate::layered::import(&temp.0, "psd", "srgb", false)?.unwrap();
    assert!(reason.contains("通道"));
    assert!(!temp.0.join("result.json").exists());
    Ok(())
}

#[test]
fn blend_if_only_requires_composite_for_non_default_ranges() -> Result<()> {
    use ag_psd::psd::{BlendingRange, BlendingRanges};
    let full = vec![0., 0., 255., 255.];
    let defaults = BlendingRanges {
        composite_gray_blend_source: full.clone(),
        composite_graph_blend_destination_range: full.clone(),
        ranges: vec![
            BlendingRange {
                source_range: full.clone(),
                dest_range: full,
            };
            3
        ],
    };
    for case in 0..=4 {
        let temp = Scratch::new();
        let mut ranges = defaults.clone();
        match case {
            1 => ranges.composite_gray_blend_source[1] = 100.,
            2 => ranges.composite_graph_blend_destination_range[2] = 150.,
            3 => ranges.ranges[1].source_range[1] = 100.,
            4 => ranges.ranges[2].dest_range[2] = 150.,
            _ => (),
        }
        let psd = Psd {
            width: 2.,
            height: 2.,
            image_data: Some(rgba(2, 2, [31, 67, 201, 255])),
            children: Some(vec![Source {
                image_data: Some(rgba(2, 2, [31, 67, 201, 255])),
                additional_info: LayerAdditionalInfo {
                    blending_ranges: Some(ranges),
                    ..Default::default()
                },
                ..Default::default()
            }]),
            ..Default::default()
        };
        let path = temp.0.join("incoming");
        fs::write(&path, ag_psd::write_psd(&psd, &WriteOptions::default()))?;
        let reason = crate::layered::import(&temp.0, "psd", "srgb", false)?;
        if case == 0 {
            assert_eq!(reason, None);
            assert!(temp.0.join("result.json").exists());
        } else {
            assert!(
                reason.is_some_and(|s| s.contains("混合条件")),
                "case {case}"
            );
            assert!(!temp.0.join("result.json").exists());
            assert!(!temp.0.join("prepared").exists());
            let preview = open(&path, &temp.0, &mut vec![], true)?;
            assert_eq!(preview.layers.len(), 1);
        }
    }
    Ok(())
}
