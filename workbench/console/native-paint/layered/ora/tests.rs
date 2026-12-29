use super::*;
use std::{fs, path::PathBuf};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("arachne-ora-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn fixture(&self, xml: &str, files: &[(&str, &[u8])]) -> PathBuf {
        let path = self.0.join("fixture.ora");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer
            .start_file(
                "mimetype",
                options.compression_method(CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(MIME).unwrap();
        writer.start_file("stack.xml", options).unwrap();
        writer.write_all(xml.as_bytes()).unwrap();
        for &(name, bytes) in files {
            writer.start_file(name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
        path
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn png(w: u32, h: u32, rgba: [u8; 4]) -> Vec<u8> {
    let info = document_png::document_png_info(w, h, png::ColorType::Rgba, 1, &[]);
    let row = rgba.repeat(w as usize);
    document_png::encode(info, false, |_| &row).unwrap()
}

fn image(children: &str) -> String {
    format!(r#"<image w="320" h="160"><stack>{children}</stack></image>"#)
}

#[test]
fn import_retries_in_place_without_touching_existing_files() -> Result<()> {
    let dir = Temp::new();
    let bytes = png(320, 160, [23, 45, 67, 89]);
    let layer = r#"<layer src="a.png"/>"#;
    let incoming = dir.0.join("incoming");
    let prepared = dir.0.join("prepared");
    let manifest = dir.0.join("result.json");
    let import = |composite| crate::layered::import(&dir.0, "ora", "srgb", composite);
    let fixture = |top: &str| {
        let xml = image(&format!("{top}{layer}{layer}"));
        fs::copy(
            dir.fixture(&xml, &[("a.png", &bytes), ("mergedimage.png", &bytes)]),
            &incoming,
        )
    };
    fs::write(dir.0.join("0000.png"), b"original")?;
    fixture(r#"<layer src="missing.png"/>"#)?;
    assert!(import(false).is_err());
    assert_eq!(fs::read(dir.0.join("0000.png"))?, b"original");
    assert!(!dir.0.join("0001.png").exists());
    assert!(!prepared.exists() && !manifest.exists());
    fixture("<filter/>")?;
    assert!(import(false)?.is_some());
    assert!(!prepared.exists() && !manifest.exists());
    fs::write(&manifest, b"prior result")?;
    assert!(import(true).is_err());
    assert_eq!(fs::read(&manifest)?, b"prior result");
    assert!(!prepared.exists());
    fs::remove_file(&manifest)?;
    assert!(import(true)?.is_none());
    let output = fs::read(&manifest)?;
    let asset = fs::read_dir(&prepared)?.next().unwrap()?.path();
    assert_eq!(fs::read(&asset)?, bytes);
    assert!(import(true).is_err());
    assert_eq!(fs::read(&manifest)?, output);
    assert_eq!(fs::read(asset)?, bytes);
    assert_eq!(fs::read(dir.0.join("0000.png"))?, b"original");
    assert!(!fs::read_dir(&dir.0)?.any(|file| file
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".layers-")));
    Ok(())
}

#[test]
fn offers_full_canvas_composite_only_for_unsupported_layers() -> Result<()> {
    let dir = Temp::new();
    let xml = image(r#"<layer src="vector.svg" composite-op="svg:plus"/>"#);
    let source = dir.fixture(&xml, &[]);
    let missing = open(&source, &dir.0, false).unwrap_err();
    assert!(!missing.is::<crate::layered::Unsupported>());
    assert!(missing.to_string().contains("没有内嵌"));
    assert!(open(&source, &dir.0, true).is_err());
    let source = dir.fixture(&xml, &[("mergedimage.png", &png(24, 12, [10, 20, 30, 40]))]);
    assert!(open(&source, &dir.0, true)
        .unwrap_err()
        .to_string()
        .contains("尺寸"));
    let merged = png(320, 160, [10, 20, 30, 40]);
    let source = dir.fixture(&xml, &[("mergedimage.png", &merged)]);
    assert!(open(&source, &dir.0, false)
        .unwrap_err()
        .is::<crate::layered::Unsupported>());
    let result = open(&source, &dir.0, true)?;
    assert_eq!(result.layers.len(), 1);
    assert_eq!(fs::read(dir.0.join("0000.png"))?, merged);
    Ok(())
}

#[test]
fn reads_top_first_stacks_and_roundtrips_names_offsets_blends_and_alpha() -> Result<()> {
    let dir = Temp::new();
    // Independent fixture. No merged image or thumbnail, as in legacy writers.
    let xml = image(
        r#"
      <stack name="标志 &amp; &quot;编号&quot;&#10;版本" isolation="auto" opacity="0.625" edit-locked="1">
        <layer src="data/top.png" name="hidden" edit-locked="true" x="-7" y="15" opacity="0.5" visibility="hidden" composite-op="svg:soft-light"/>
        <layer src="data/bg.png" name="line" composite-op="svg:color-burn"/>
      </stack>
      <layer src="data/bg.png" name="bottom"/>"#,
    );
    let top = png(1, 1, [111, 22, 33, 77]);
    let bg = png(4, 1, [1, 2, 3, 255]);
    let source = dir.fixture(&xml, &[("data/top.png", &top), ("data/bg.png", &bg)]);
    let mut stack = read(&source, &dir.0)?;
    assert!(stack.layers.iter().all(|l| l.srgb_blend));
    stack.layers[0].srgb_blend = false;
    stack.layers[0].editing.position_locked = true;
    stack.layers[0].editing.color_tag = Some("red".into());
    assert_eq!((stack.width, stack.height), (320, 160));
    let [bottom, group] = stack.layers.as_slice() else {
        panic!()
    };
    assert_eq!(bottom.name, "bottom");
    assert!(bottom.visible);
    assert_eq!(bottom.opacity, 1.0);
    assert_eq!(bottom.blend, "normal");
    assert_eq!(group.name, "标志 & \"编号\"\n版本");
    assert_eq!(group.opacity, 0.625);
    assert_eq!(group.blend, "passThrough");
    assert!(group.file.is_none());
    let [line, hidden] = group.children.as_deref().unwrap() else {
        panic!()
    };
    assert_eq!(line.blend, "colorBurn");
    assert_eq!(hidden.blend, "softLight");
    assert_eq!((hidden.x, hidden.y), (-7, 15));
    assert_eq!(hidden.opacity, 0.5);
    assert!(!hidden.visible);
    assert!(group.editing.locked && hidden.editing.locked);
    assert!(!line.editing.locked);
    let bytes = fs::read(dir.0.join(hidden.file.as_ref().unwrap()))?;
    assert_eq!(document_png::glb_png_rgba(&bytes)?.1, [[111, 22, 33, 77]]);

    let merged = png(320, 160, [4, 111, 77, 255]);
    fs::write(dir.0.join("merged.png"), &merged)?;
    let output = dir.0.join("roundtrip.ora");
    write(&stack, &dir.0, &output)?;
    let mut zip = open_archive(&output)?;
    let first = zip.by_index(0)?;
    assert_eq!(first.name(), "mimetype");
    assert_eq!(first.compression(), CompressionMethod::Stored);
    drop(first);
    assert_eq!(member(&mut zip, "mergedimage.png", PNG_LIMIT)?, merged);
    let thumb = member(&mut zip, "Thumbnails/thumbnail.png", PNG_LIMIT)?;
    let (size, pixels) = document_png::glb_png_rgba(&thumb)?;
    assert!(size[0] <= 256 && size[0] == size[1] * 2);
    assert_eq!(pixels[0], [4, 111, 77, 255]);
    let xml = String::from_utf8(member(&mut zip, "stack.xml", XML_LIMIT)?)?;
    assert!(xml.contains("isolation=\"auto\""));
    assert!(xml.find("hidden").unwrap() < xml.find("bottom").unwrap());
    assert_eq!(zip.len(), 7);
    let imported = Temp::new();
    let copy = read(&output, &imported.0)?;
    assert_eq!(serde_json::to_value(&copy)?, serde_json::to_value(&stack)?);
    Ok(())
}

#[test]
fn mixed_layers_preserve_16_bit_samples_alpha_and_composite() -> Result<()> {
    let dir = Temp::new();
    let xml = image(r#"<layer src="low.png"/><layer src="high.png"/>"#);
    let row: Vec<u8> = (0..320u16)
        .flat_map(|x| [0x3200 + x, 0xb001 - x, 0x8222, 0x8020 + x])
        .flat_map(u16::to_be_bytes)
        .collect();
    let mut info = document_png::document_png_info(320, 160, png::ColorType::Rgba, 1, &[]);
    info.bit_depth = png::BitDepth::Sixteen;
    let wide = document_png::encode(info, false, |_| &row)?;
    let low = png(1, 1, [17, 33, 45, 101]);
    let source = dir.fixture(&xml, &[("high.png", &wide), ("low.png", &low)]);
    let stack = read(&source, &dir.0)?;
    assert_eq!(stack.bit_depth, 16);
    fs::write(dir.0.join("merged.png"), &wide)?;
    let output = dir.0.join("mixed.ora");
    write(&stack, &dir.0, &output)?;
    let thumb = member(
        &mut open_archive(&output)?,
        "Thumbnails/thumbnail.png",
        PNG_LIMIT,
    )?;
    assert_eq!(thumb[24], 8);
    for composite in [false, true] {
        let copy = Temp::new();
        let reopened = open(&output, &copy.0, composite)?;
        assert_eq!(reopened.bit_depth, 16);
        let mut reader =
            document_png::open_raster(copy.0.join(reopened.layers[0].file.as_ref().unwrap()))?;
        assert_eq!(
            reader.output_color_type(),
            (png::ColorType::Rgba, png::BitDepth::Sixteen)
        );
        assert_eq!(reader.next_row()?.unwrap().data(), row);
    }
    Ok(())
}

#[test]
fn converts_wide_gray_directly_to_project_rgb() -> Result<()> {
    let dir = Temp::new();
    let mut info = png::Info::with_size(2, 1);
    info.color_type = png::ColorType::GrayscaleAlpha;
    info.bit_depth = png::BitDepth::Sixteen;
    let gray = document_png::encode(info, false, |_| {
        &[0x43, 0x17, 0x72, 0x11, 0x43, 0x25, 0x81, 0x33]
    })?;
    let source = dir.fixture(&image(r#"<layer src="gray.png"/>"#), &[("gray.png", &gray)]);
    let stack = open_in_space(&source, &dir.0, false, "display-p3", None)?;
    let mut reader = document_png::open_raster(dir.0.join(stack.layers[0].file.as_ref().unwrap()))?;
    assert_eq!(
        reader.output_color_type(),
        (png::ColorType::Rgba, png::BitDepth::Sixteen)
    );
    let row = reader.next_row()?.unwrap();
    let bytes = row.data();
    assert_ne!(&bytes[..2], &bytes[8..10]);
    assert_eq!(&bytes[6..8], &[0x72, 0x11]);
    assert_eq!(&bytes[14..], &[0x81, 0x33]);
    Ok(())
}

#[test]
fn converts_rgb_and_defaults_to_isolated_groups() -> Result<()> {
    let dir = Temp::new();
    let xml = image(r#"<stack name="组"><layer src="data/rgb.png"/></stack>"#);
    let info = document_png::document_png_info(1, 1, png::ColorType::Rgb, 1, &[]);
    let rgb = document_png::encode(info, false, |_| &[8, 42, 79])?;
    let path = dir.fixture(&xml, &[("data/rgb.png", &rgb)]);
    let stack = read(&path, &dir.0)?;
    assert_eq!(stack.layers[0].blend, "normal");
    let layer = &stack.layers[0].children.as_ref().unwrap()[0];
    let bytes = fs::read(dir.0.join(layer.file.as_ref().unwrap()))?;
    assert_eq!(bytes[25], 6); // PNG color type truecolor with alpha
    assert_eq!(document_png::glb_png_rgba(&bytes)?.1, [[8, 42, 79, 255]]);
    Ok(())
}

#[test]
fn rejects_unsafe_entries_damaged_pixels_and_unrepresentable_effects() {
    let dir = Temp::new();
    let bitmap = png(2, 1, [99, 0, 0, 255]);
    let layer = r#"<layer src="data/a.png"/>"#;
    let xml = image(layer);
    for name in [
        "../outside.png",
        "/root.png",
        "data/../a.png",
        r"..\escape.png",
        "C:/name.png",
    ] {
        let source = dir.fixture(&xml, &[(name, &bitmap), ("data/a.png", &bitmap)]);
        assert!(read(&source, &dir.0).is_err(), "{name}");
    }
    for bad in [
        image(r#"<layer src="../outside.png"/>"#),
        image(r#"<layer src="https://invalid.example/remote.png"/>"#),
        image(r#"<layer src="data/a.png" composite-op="svg:dst-out"/>"#),
        image(r#"<layer src="data/a.png" opacity="NaN"/>"#),
        image(r#"<layer src="data/a.png"><filter/></layer>"#),
        image(r#"<layer src="data/missing.png"/>"#),
        format!(r#"<!DOCTYPE image [<!ENTITY x "external">]>{xml}"#),
        xml.replace("320", "999999"),
        image(&format!(
            "{}{layer}{}",
            "<stack>".repeat(MAX_DEPTH + 1),
            "</stack>".repeat(MAX_DEPTH + 1)
        )),
        " ".repeat(XML_LIMIT as usize + 1),
    ] {
        let source = dir.fixture(&bad, &[("data/a.png", &bitmap)]);
        assert!(read(&source, &dir.0).is_err());
    }
    let mut bad_crc = bitmap.clone();
    bad_crc[29] ^= 1;
    for bad in [&bitmap[..bitmap.len() - 4], &bad_crc] {
        let source = dir.fixture(&xml, &[("data/a.png", bad)]);
        assert!(read(&source, &dir.0).is_err());
    }
    assert!(!dir.0.join("0000.png").exists());
}

#[test]
fn repeated_layer_references_consume_decoded_pixel_budget() -> Result<()> {
    let dir = Temp::new();
    let bitmap = png(2, 1, [99, 0, 0, 255]);
    let source = dir.fixture(&image(""), &[("data/a.png", &bitmap)]);
    let mut import = Import {
        working: "srgb",
        spool: crate::glb_surface_cache::StageDir::create(&dir.0, ".ora-")?,
        depth: 8,
        zip: open_archive(&source)?,
        dir: &dir.0,
        count: 1,
        bytes: LAYER_LIMIT,
        pixels: 3,
        decoded: BTreeMap::new(),
        aliases: None,
    };
    import.raster("data/a.png")?;
    import.count += 1;
    assert!(import.raster("data/a.png").is_err());
    assert!(!dir.0.join("0001.png").exists());
    import.pixels = 2;
    import.bytes = bitmap.len() as u64 - 1;
    assert!(import.raster("data/a.png").is_err());
    assert!(!dir.0.join("0001.png").exists());
    import.bytes = bitmap.len() as u64;
    import.raster("data/a.png")?;
    assert_eq!((import.bytes, import.pixels), (0, 0));
    assert_eq!(fs::read(dir.0.join("0001.png"))?, bitmap);
    fs::write(dir.0.join("0001.png"), b"changed")?;
    assert_eq!(fs::read(dir.0.join("0000.png"))?, bitmap);
    let mut aliases = BTreeMap::new();
    import.aliases = Some(&mut aliases);
    import.count += 1;
    assert!(import.raster("data/a.png").is_err());
    import.bytes = bitmap.len() as u64;
    assert!(import.raster("data/a.png").is_err());
    import.bytes = bitmap.len() as u64;
    import.pixels = 2;
    assert_eq!(import.raster("data/a.png")?, "0002.png");
    assert_eq!((import.bytes, import.pixels), (0, 0));
    drop(import);
    assert_eq!(aliases["0002.png"], "0000.png");
    assert!(!dir.0.join("0002.png").exists());
    Ok(())
}

#[test]
fn shared_png_in_nested_groups_keeps_independent_layer_metadata() -> Result<()> {
    let dir = Temp::new();
    let xml = image(r#"<layer src="a.png" x="-4"/><stack><layer src="a.png" x="6"/></stack>"#);
    let pixels = png(2, 2, [9, 8, 7, 6]);
    fs::copy(
        dir.fixture(&xml, &[("a.png", &pixels)]),
        dir.0.join("incoming"),
    )?;
    assert!(crate::layered::import(&dir.0, "ora", "srgb", false)?.is_none());
    let result: serde_json::Value = serde_json::from_slice(&fs::read(dir.0.join("result.json"))?)?;
    let layers = &result["stack"]["layers"];
    let a = &layers[0]["children"][0];
    let b = &layers[1];
    assert_eq!(a["x"], 6);
    assert_eq!(b["x"], -4);
    assert_ne!(a["file"], b["file"]);
    let assets = result["assets"].as_object().unwrap();
    assert_eq!(assets.len(), 2);
    assert_eq!(
        assets[a["file"].as_str().unwrap()],
        assets[b["file"].as_str().unwrap()]
    );
    assert_eq!(fs::read_dir(dir.0.join("prepared"))?.count(), 1);
    Ok(())
}

#[test]
fn clipped_layers_fail_before_publishing_a_partial_document() -> Result<()> {
    let dir = Temp::new();
    let png = png(3, 2, [71, 85, 109, 127]);
    let source = dir.fixture(
        &image(r#"<layer src="data/a.png"/>"#),
        &[("data/a.png", &png)],
    );
    let mut stack = read(&source, &dir.0)?;
    assert_eq!(fs::read(dir.0.join("0000.png"))?, png);
    assert!(!stack.layers[0].clipped);
    stack.layers[0].clipped = true;
    let output = dir.0.join("clipped.ora");
    assert!(write(&stack, &dir.0, &output)
        .unwrap_err()
        .to_string()
        .contains("剪贴"));
    assert!(!output.exists());
    Ok(())
}
