//! Discard intermediate paint bakes after UDIM packing. Original glTF assets
//! may be referenced by unknown extensions, so their indices and bytes are fixed.
use super::*;

// These are the only material slots to which this writer assigns new images.
// Preserve the raw JSON of every untouched slot, including extension properties.
fn slots(materials: &mut [Object], mut visit: impl FnMut(usize) -> usize) -> Result<()> {
    let mut slot = |parent: &mut Object, key| -> Result<bool> {
        let Some(mut info) = field::<Object>(parent, key)? else {
            return Ok(false);
        };
        let Some(old) = field::<usize>(&info, "index")? else {
            return Ok(false);
        };
        let new = visit(old);
        if new == old {
            return Ok(false);
        }
        set(&mut info, "index", new)?;
        set(parent, key, info)?;
        Ok(true)
    };
    for material in materials {
        if let Some(mut pbr) = field::<Object>(material, "pbrMetallicRoughness")? {
            let a = slot(&mut pbr, "baseColorTexture")?;
            let b = slot(&mut pbr, "metallicRoughnessTexture")?;
            if a || b {
                set(material, "pbrMetallicRoughness", pbr)?;
            }
        }
        for key in ["normalTexture", "emissiveTexture", "occlusionTexture"] {
            slot(material, key)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn insert_uv(dst: &mut Textures, bytes: &[u8; 8]) -> Object {
        let view = dst.views.len();
        dst.views.push(
            object(json!({"buffer":0,"byteOffset":dst.binary.len(),"byteLength":8,"target":34962}))
                .unwrap(),
        );
        dst.binary.extend(bytes);
        object(json!({"bufferView":view})).unwrap()
    }

    #[test]
    fn drop_only_unreferenced_generated_bytes_between_uvs() {
        // Two imported texture slots share one source identified by a custom extension.
        let mut dst = Textures {
            side: 512,
            generated: HashMap::new(),
            binary: vec![9; 8],
            views: vec![object(json!({"buffer":0,"byteLength":8})).unwrap()],
            images: vec![object(json!({"bufferView":0})).unwrap()],
            textures: vec![
                object(json!({"source":0})).unwrap(),
                object(json!({"extensions":{"EXT_third_party":{"source":0}}})).unwrap(),
            ],
        };
        let mut uv = vec![insert_uv(&mut dst, b"first_uv")];
        let red = |_| [255, 0, 0, 255];
        dst.png("discard", [2, 2], false, red).unwrap();
        uv.push(insert_uv(&mut dst, b"other_uv"));
        let pos = dst.binary.len();
        let map = dst
            .png("keep", [2, 2], false, |i| [1, 2, 3, i as u8])
            .unwrap();
        let bytes = dst.binary[pos..].to_vec();
        uv.push(insert_uv(&mut dst, b"third_uv"));
        dst.png("unused", [1, 1], false, red).unwrap();
        let mut mats = vec![
            object(json!({"normalTexture":{"index":3,"scale":0.2},"pbrMetallicRoughness":{"baseColorTexture":map}})).unwrap(),
            object(json!({"emissiveTexture":map,"occlusionTexture":{"index":1}})).unwrap(),
        ];
        finish(&mut dst, &mut mats, &mut uv).unwrap();
        let doc = serde_json::to_value(&mats).unwrap();
        assert_eq!(doc[0]["normalTexture"], json!({"index":2,"scale":0.2}));
        assert_eq!(
            doc[0]["pbrMetallicRoughness"]["baseColorTexture"],
            json!({"index":2})
        );
        assert_eq!(doc[1]["emissiveTexture"], json!({"index":2}));
        assert_eq!(doc[1]["occlusionTexture"], json!({"index":1}));
        assert_eq!(dst.textures.len(), 3);
        assert!(dst.textures[1].contains_key("extensions"));
        assert_eq!(required::<usize>(&dst.textures[2], "source").unwrap(), 1);
        assert_eq!(required::<usize>(&dst.images[1], "bufferView").unwrap(), 3);
        assert_eq!(dst.generated.len(), 1);
        assert_eq!(dst.generated.values().next(), Some(&2));
        assert_eq!(dst.views.len(), 5);
        assert_eq!(
            dst.binary,
            [&[9; 8][..], b"first_uvother_uv", &bytes, b"third_uv"].concat()
        );
        for (a, data) in uv.iter().zip([b"first_uv", b"other_uv", b"third_uv"]) {
            let view = &dst.views[required::<usize>(a, "bufferView").unwrap()];
            let start = required::<usize>(view, "byteOffset").unwrap();
            assert_eq!(&dst.binary[start..start + 8], data);
        }
        // All remaining active references are stable on a second pass.
        let snapshot = serde_json::to_vec(&mats).unwrap();
        finish(&mut dst, &mut mats, &mut uv).unwrap();
        assert_eq!(serde_json::to_vec(&mats).unwrap(), snapshot);
    }
}

/// At this point all reads and writes by the atlas encoder have finished.
/// Each Textures::append adds one texture, one image and one view. Only
/// remapped UV views can occur between them. Move that suffix in place.
pub(super) fn finish(
    dst: &mut Textures,
    materials: &mut [Object],
    uv: &mut [Object],
) -> Result<()> {
    let count = dst.generated.len();
    if count == 0 {
        return Ok(());
    }
    let first = dst.textures.len() - count;
    let mut used = vec![false; count];
    slots(materials, |index| {
        if let Some(flag) = index.checked_sub(first).and_then(|i| used.get_mut(i)) {
            *flag = true;
        }
        index
    })?;
    if used.iter().all(|flag| *flag) {
        return Ok(());
    }

    let first_image = dst.images.len() - count;
    let images = dst.images.split_off(first_image);
    let textures = dst.textures.split_off(first);
    let view_start: usize = required(&images[0], "bufferView")?;
    let mut removed = HashSet::new();
    let mut moved = Vec::with_capacity(count);
    for ((mut texture, image), keep) in textures.into_iter().zip(images).zip(&used) {
        moved.push(dst.textures.len());
        if *keep {
            set(&mut texture, "source", dst.images.len())?;
            dst.images.push(image);
            dst.textures.push(texture);
        } else {
            removed.insert(required::<usize>(&image, "bufferView")?);
        }
    }
    slots(materials, |i| {
        i.checked_sub(first)
            .and_then(|k| moved.get(k))
            .copied()
            .unwrap_or(i)
    })?;
    dst.generated.retain(|_, old| {
        let index = *old - first;
        *old = moved[index];
        used[index]
    });

    let views = dst.views.split_off(view_start);
    let mut cursor: usize = required(&views[0], "byteOffset")?;
    let mut remap = Vec::with_capacity(views.len());
    for (i, mut view) in views.into_iter().enumerate() {
        remap.push(dst.views.len());
        if removed.contains(&(view_start + i)) {
            continue;
        }
        let start = required::<usize>(&view, "byteOffset")?;
        let len = required::<usize>(&view, "byteLength")?.next_multiple_of(4);
        if start != cursor {
            dst.binary.copy_within(start..start + len, cursor);
            set(&mut view, "byteOffset", cursor)?;
        }
        cursor += len;
        dst.views.push(view);
    }
    dst.binary.truncate(cursor);
    for item in dst.images[first_image..].iter_mut().chain(uv) {
        let old = required::<usize>(item, "bufferView")?;
        // A tile without a texture override can emit UVs before the first map.
        if old >= view_start {
            set(
                item,
                "bufferView",
                *remap.get(old - view_start).ok_or(REFERENCE)?,
            )?;
        }
    }
    Ok(())
}
