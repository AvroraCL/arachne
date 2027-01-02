use super::*;

#[test]
fn packed_pages_preserve_scalar_color_and_odd_edges() {
    for (format, stride) in [(png::ColorType::Grayscale, 1), (png::ColorType::Rgb, 3)] {
        let (w, h) = (19, 11);
        let mut pixels = vec![72u8; w * h * stride];
        for y in 0..h {
            for x in 8..w {
                for c in 0..stride {
                    pixels[(y * w + x) * stride + c] = (x + 37 * y + c * 55) as u8;
                }
            }
        }
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, w as u32, h as u32);
        encoder.set_color(format);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&pixels)
            .unwrap();
        let words = pack(
            crate::document_png::open_png(std::io::Cursor::new(png)).unwrap(),
            &PageBudget(AtomicUsize::new(0)),
        )
        .unwrap();
        assert_eq!(words[2], 0x80484848);
        for y in 0..h {
            for x in 0..w {
                let page = words[2 + y / 8 * 3 + x / 8];
                let i = y % 8 * 8 + x % 8;
                let start = (page & 0x3fffffff) as usize;
                let rgb = match page >> 30 {
                    2 => page,
                    1 => ((words[start + i / 4] >> (i % 4 * 8)) & 255) * 0x010101,
                    0 => words[start + i],
                    _ => unreachable!(),
                };
                for c in 0..stride {
                    assert_eq!(rgb.to_le_bytes()[c], pixels[(y * w + x) * stride + c]);
                }
            }
        }
    }
}

#[test]
fn atlas_upload_keeps_absolute_bindings_and_relative_pages_in_source_order() {
    let dir = std::env::temp_dir().join(format!("arachne-atlas-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let paths = [dir.join("wide.png"), dir.join("small.png")];
    for (path, width, value) in [(&paths[0], 19, 53), (&paths[1], 1, 211)] {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, width, 9);
        encoder.set_color(png::ColorType::Grayscale);
        let mut pixels = vec![value; width as usize * 9];
        pixels[0] = 0;
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&pixels)
            .unwrap();
        std::fs::write(path, bytes).unwrap();
    }
    let files = json!({"a":paths[0],"b":paths[1],"alias":paths[0]});
    let input = json!({"material":"body","maps":{"color":"a","ao":"b"},
        "textureSets":{"glass":{"roughness":"alias"}}});
    let atlas = Atlas::new(&input, &files).unwrap();
    assert_eq!(atlas.count(), 2);
    assert!(atlas.has_maps(atlas.slots["body"]));
    assert!(!atlas.has_maps(0));
    let words: Vec<_> = atlas.chunks().flatten().copied().collect();
    assert_eq!(atlas.byte_len(), words.len() * 4);
    let body = atlas.slots["body"];
    assert_eq!(words[body], words[atlas.slots["glass"] + 2]);
    for (index, width, value) in [(body, 19, 53), (body + 5, 1, 211)] {
        let start = words[index] as usize;
        assert_eq!(&words[start..start + 2], &[width, 9]);
        let first = words[start + 2];
        assert_eq!(first >> 30, 1);
        let address = start + (first & 0x3fffffff) as usize;
        assert_eq!(words[address] & 255, 0);
        assert_eq!(words[address + 2] & 255, value);
        let last = start + 2 + (width as usize).div_ceil(SIDE) * 2 - 1;
        assert_eq!(words[last], 0x80000000 | value * 0x010101);
    }
    std::fs::write(&paths[1], b"bad").unwrap();
    assert!(Atlas::new(&input, &files).is_err());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn decoded_pages_share_the_header_budget() {
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, 2, 1);
    encoder.set_color(png::ColorType::Grayscale);
    encoder
        .write_header()
        .unwrap()
        .write_image_data(&[13, 14])
        .unwrap();
    let reader = || crate::document_png::open_png(std::io::Cursor::new(&png)).unwrap();
    let words = 3 + SIDE * SIDE / 4;
    let budget = PageBudget(AtomicUsize::new(MAX - 2 * words + 1));
    assert_eq!(pack(reader(), &budget).unwrap().len(), words);
    assert!(pack(reader(), &budget).is_err());
    assert!(load_maps(&[], MAX + 1).is_err());
}

#[test]
fn project_requires_coverage_of_embedded_channels() {
    let mat = json!({"pbrMetallicRoughness":{"metallicRoughnessTexture":{"index":0}}});
    let mut atlas = Atlas::new(&Value::Null, &json!({})).unwrap();
    assert!(atlas.check_material(&mat, 0).is_err());
    atlas.bindings.extend([0, 7, 0, 0, 0, 0]);
    assert!(atlas.check_material(&mat, 1).is_err());
    atlas.bindings[3] = 8;
    assert!(atlas.check_material(&mat, 1).is_ok());
    assert!(atlas
        .check_material(&json!({"alphaMode":"MASK"}), 0)
        .is_err());
    let preview = Atlas::new(&Value::Null, &Value::Null).unwrap();
    assert!(preview.check_material(&mat, 0).is_ok());
}

#[test]
fn transfer_follows_reference_resize_and_png_tag() {
    let mut input = json!({"settings":{"width":512,"height":384},"referenceMemoryMiB":6144});
    let sizes = [
        [4096, 4096],
        [4096, 4096],
        [64, 64],
        [4096, 4096],
        [4096, 4096],
    ];
    let tagged = [true, false, true, true, true];
    assert_eq!(
        canvas_transfers(&input, &sizes, &tagged).unwrap(),
        [true, false, false, true, true]
    );
    input["referenceMemoryMiB"] = json!(24576);
    assert_eq!(
        canvas_transfers(&input, &sizes, &tagged).unwrap(),
        [false; 5]
    );
    input["referenceMemoryMiB"] = Value::Null;
    assert_eq!(
        canvas_transfers(&input, &[[4096, 4096]; 25], &[true; 25]).unwrap(),
        [false; 25]
    );
}

#[test]
fn reference_plan_accepts_tiled_8k_without_reducing_native_maps() {
    let input = json!({"settings":{"width":8192,"height":8192},"referenceMemoryMiB":6144});
    assert_eq!(
        canvas_transfers(&input, &[[128, 128]], &[true]).unwrap(),
        [false]
    );
}
