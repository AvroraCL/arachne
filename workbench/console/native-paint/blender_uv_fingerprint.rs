//! Fingerprint registered Blender UVs through the same ordered stream as the cache.

use crate::{
    blender_api::{Api, Object, Result},
    blender_hash::write_uv_points,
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
