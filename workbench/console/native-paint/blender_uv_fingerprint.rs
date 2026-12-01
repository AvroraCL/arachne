//! Fingerprint registered Blender UVs through the same ordered stream as the cache.

use crate::{
    blender_api::{Api, Object, Result},
    file_hash::digest_hex,
};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, BufWriter, Write},
    path::Path,
};

pub(crate) fn fingerprint(api: &Api, scene: &Object<'_>) -> Result<String> {
    let mut meshes = Vec::new();
    for object in scene.attr(c"objects")?.items()? {
        if object.attr(c"type")?.text()? == "MESH" {
            meshes.push(object);
        }
    }
    let mut digest = Sha256::new();
    stream_uvs(api, &meshes, |bytes| {
        digest.update(bytes);
        Ok(())
    })?;
    Ok(digest_hex(digest.finalize()))
}

pub(crate) fn write_stream(api: &Api, meshes: &[Object<'_>], path: &Path) -> Result<()> {
    let mut file = BufWriter::new(File::create(path)?);
    stream_uvs(api, meshes, |bytes| file.write_all(bytes))?;
    file.flush()?;
    Ok(())
}

fn stream_uvs(
    api: &Api,
    meshes: &[Object<'_>],
    mut write: impl FnMut(&[u8]) -> io::Result<()>,
) -> Result<()> {
    let mut meshes = meshes
        .iter()
        .map(|object| Ok((object.attr(c"name")?.text()?.to_owned(), object)))
        .collect::<Result<Vec<_>>>()?;
    meshes.sort_unstable_by(|(a, _), (b, _)| a.cmp(b));
    let mut points = Vec::<[f32; 2]>::new();
    for (name, object) in meshes {
        write(name.as_bytes())?;
        for layer in object.attr(c"data")?.attr(c"uv_layers")?.items()? {
            write(layer.attr(c"name")?.text()?.as_bytes())?;
            let (values, property) = uv_values(api, &layer)?;
            let count = values.len()?;
            points.try_reserve_exact(count.saturating_sub(points.len()))?;
            points.resize(count, [0., 0.]);
            values.read_floats(property, points.as_flattened_mut())?;
            write_uv_points(&points, &mut write)?;
        }
    }
    Ok(())
}

fn write_uv_points(
    points: &[[f32; 2]],
    mut write: impl FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    if cfg!(target_endian = "little") {
        // Float pairs are contiguous and have no padding.
        let bytes =
            unsafe { std::slice::from_raw_parts(points.as_ptr().cast(), size_of_val(points)) };
        write(bytes)?;
    } else {
        for coordinate in points.as_flattened() {
            write(&coordinate.to_le_bytes())?;
        }
    }
    Ok(())
}

pub(crate) fn uv_values<'py>(
    api: &'py Api,
    layer: &Object<'py>,
) -> Result<(Object<'py>, &'static str)> {
    if layer.has_attr(c"uv") {
        let values = layer.attr(c"uv")?;
        if values.raw() != api.import(c"builtins")?.attr(c"None")?.raw() {
            return Ok((values, "vector"));
        }
    }
    Ok((layer.attr(c"data")?, "uv"))
}

#[cfg(test)]
mod tests {
    use super::write_uv_points;
    use std::io;

    #[test]
    fn fingerprint_uses_original_corner_order_and_little_endian_bytes() {
        let mut bytes = Vec::new();
        write_uv_points(&[], |chunk| {
            bytes.extend_from_slice(chunk);
            Ok(())
        })
        .unwrap();
        assert!(bytes.is_empty());
        write_uv_points(&[[-0.0, 0.75], [1.0, -0.5]], |chunk| {
            bytes.extend_from_slice(chunk);
            Ok(())
        })
        .unwrap();
        assert_eq!(
            bytes,
            [0, 0, 0, 128, 0, 0, 64, 63, 0, 0, 128, 63, 0, 0, 0, 191]
        );
        let error = write_uv_points(&[[0.0, 0.0]], |_| {
            Err(io::Error::other("UV stream writer failed"))
        })
        .unwrap_err();
        assert_eq!(error.to_string(), "UV stream writer failed");
    }
}
