//! Fingerprint registered Blender UVs through the same ordered stream as the cache.

use crate::{
    blender_api::{Api, Object, Result},
    blender_hash::write_uv_points,
    file_hash::digest_hex,
};
use sha2::{Digest, Sha256};

pub(crate) fn fingerprint(api: &Api, scene: &Object<'_>) -> Result<String> {
    let mut meshes = Vec::new();
    for object in scene.attr(c"objects")?.items()? {
        if object.attr(c"type")?.text()? == "MESH" {
            meshes.push((object.attr(c"name")?.text()?.to_owned(), object));
        }
    }
    meshes.sort_unstable_by(|(a, _), (b, _)| a.cmp(b));
    let none = api.import(c"builtins")?.attr(c"None")?;
    let mut points = Vec::<[f32; 2]>::new();
    let mut digest = Sha256::new();
    for (name, object) in meshes {
        digest.update(name.as_bytes());
        for layer in object.attr(c"data")?.attr(c"uv_layers")?.items()? {
            digest.update(layer.attr(c"name")?.text()?.as_bytes());
            let uv = if layer.has_attr(c"uv") {
                layer.attr(c"uv")?
            } else {
                none.share()
            };
            let (values, property) = if uv.raw() == none.raw() {
                (layer.attr(c"data")?, "uv")
            } else {
                (uv, "vector")
            };
            let count = values.len()?;
            points.try_reserve_exact(count.saturating_sub(points.len()))?;
            points.resize(count, [0., 0.]);
            values.read_floats(property, &mut points)?;
            write_uv_points(&points, |bytes| {
                digest.update(bytes);
                Ok(())
            })?;
        }
    }
    Ok(digest_hex(digest.finalize()))
}
