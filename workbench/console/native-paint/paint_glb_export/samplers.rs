//! Baked images may be shared across slots while samplers are per texture.
//! Rebind only generated textures, after UDIM compaction. Never duplicate
//! image bytes or reapply a KHR_texture_transform already baked into UV0.
use super::*;
use serde_json::{value::RawValue, Value};

pub(super) fn restore(
    scene: &Object,
    materials: &mut [Object],
    textures: &mut Textures,
    layouts: &HashMap<String, udim_delivery::Layout>,
) -> Result<()> {
    let Some(raw) = scene.get("samplers") else {
        return Ok(());
    };
    if textures.generated.is_empty() {
        return Ok(());
    }
    let sampler_count = serde_json::from_str::<Vec<&RawValue>>(raw.get())?.len();
    let originals = scene
        .get("materials")
        .map(|raw| serde_json::from_str::<Vec<&RawValue>>(raw.get()))
        .transpose()?
        .unwrap_or_default();
    let end = textures.textures.len();
    let first_generated = textures
        .textures
        .len()
        .checked_sub(textures.generated.len())
        .ok_or(INVALID)?;
    let mut seen = HashSet::new();
    let mut bindings = HashMap::new();

    for (i, material) in materials.iter_mut().enumerate() {
        let name = field::<String>(material, "name")?.unwrap_or_default();
        let original = if layouts.get(&name).is_some_and(|layout| layout.active()) {
            None
        } else {
            originals
                .get(i)
                .map(|raw| serde_json::from_str::<Value>(raw.get()))
                .transpose()?
        };
        let mut assign = |parent: &mut Object, original: Option<&Value>, key| -> Result<bool> {
            let Some(mut info) = field::<Object>(parent, key)? else {
                return Ok(false);
            };
            let index = required::<usize>(&info, "index")?;
            if index < first_generated {
                return Ok(false);
            }
            if index >= end {
                return Err(REFERENCE.into());
            }
            let mut sampler = None;
            if let Some(source) = original.and_then(|slot| slot.get(key)) {
                // A replacement on UV0 does not inherit a different UV set's sampler.
                let uv = source["extensions"]["KHR_texture_transform"]["texCoord"]
                    .as_u64()
                    .or_else(|| source["texCoord"].as_u64())
                    .unwrap_or(0);
                if uv == 0 {
                    let source = source["index"].as_u64().ok_or(REFERENCE)? as usize;
                    if source >= first_generated {
                        return Err(REFERENCE.into());
                    }
                    sampler = field::<usize>(&textures.textures[source], "sampler")?;
                    if sampler.is_some_and(|s| s >= sampler_count) {
                        return Err(REFERENCE.into());
                    }
                }
            }
            let target = match bindings.get(&(index, sampler)) {
                Some(&target) => target,
                None => {
                    let target = if seen.insert(index) {
                        index
                    } else {
                        // Same PNG but another slot needs a different sampler.
                        let source = required::<usize>(&textures.textures[index], "source")?;
                        textures.textures.push(object(json!({"source":source}))?);
                        textures.textures.len() - 1
                    };
                    if let Some(sampler) = sampler {
                        set(&mut textures.textures[target], "sampler", sampler)?;
                    }
                    bindings.insert((index, sampler), target);
                    target
                }
            };
            if index == target {
                return Ok(false);
            }
            set(&mut info, "index", target)?;
            set(parent, key, info)?;
            Ok(true)
        };
        if let Some(mut pbr) = field::<Object>(material, "pbrMetallicRoughness")? {
            let src = original
                .as_ref()
                .and_then(|m| m.get("pbrMetallicRoughness"));
            let color = assign(&mut pbr, src, "baseColorTexture")?;
            let packed = assign(&mut pbr, src, "metallicRoughnessTexture")?;
            if color || packed {
                set(material, "pbrMetallicRoughness", pbr)?;
            }
        }
        for key in ["normalTexture", "occlusionTexture", "emissiveTexture"] {
            assign(material, original.as_ref(), key)?;
        }
    }
    Ok(())
}

#[test]
fn identical_paint_keeps_independent_samplers_and_shared_pixels() -> Result<()> {
    let scene = object(json!({
        "samplers":[{"wrapS":33071},{"wrapT":33648}],
        "materials":[
            {"pbrMetallicRoughness":{"baseColorTexture":{"index":0}},"normalTexture":{"index":1}},
            {"normalTexture":{"index":0},"emissiveTexture":{"index":0,"extensions":{"KHR_texture_transform":{"texCoord":1}}}},
            {"name":"atlas","normalTexture":{"index":0}},
            {"normalTexture":{"index":1}}
        ]
    }))?;
    let mut textures = Textures {
        side: 512,
        generated: HashMap::new(),
        binary: vec![],
        views: vec![],
        images: vec![],
        textures: vec![
            object(json!({"source":7,"sampler":0}))?,
            object(json!({"source":7,"sampler":1}))?,
        ],
    };
    let map = textures.png("ink", [2, 2], false, |i| [i as u8, 0, 0, 255])?;
    let mut materials = vec![
        object(json!({"pbrMetallicRoughness":{"baseColorTexture":map},"normalTexture":map}))?,
        object(json!({"normalTexture":map,"emissiveTexture":map}))?,
        object(json!({"name":"atlas","normalTexture":map}))?,
        object(json!({"normalTexture":{"index":1}}))?,
    ];
    let layouts = serde_json::from_value(json!({"atlas":{"tiles":[{"number":1001}]}}))?;
    restore(&scene, &mut materials, &mut textures, &layouts)?;
    let bindings = serde_json::to_value(materials)?;
    assert_eq!(
        bindings[0]["pbrMetallicRoughness"]["baseColorTexture"]["index"],
        2
    );
    assert_eq!(bindings[0]["normalTexture"]["index"], 3);
    assert_eq!(bindings[1]["normalTexture"]["index"], 2);
    assert_eq!(bindings[1]["emissiveTexture"]["index"], 4);
    assert_eq!(bindings[2]["normalTexture"]["index"], 4);
    assert_eq!(bindings[3]["normalTexture"]["index"], 1);
    assert_eq!(textures.images.len(), 1);
    assert_eq!(
        serde_json::to_value(&textures.textures[2..])?,
        json!([
            {"source":0,"sampler":0},{"source":0,"sampler":1},{"source":0}
        ])
    );
    Ok(())
}
