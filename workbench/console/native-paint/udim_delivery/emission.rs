// A glTF atlas has one intensity shared by every emissive texel. Choose a
// per-channel range that contains both the authored radiance and [0, 1] for
// the painted tiles. This keeps a bright red source from sacrificing the
// precision of green and blue. Fully overridden tiles need no HDR multiplier.
use super::*;

const EXT: &str = "KHR_materials_emissive_strength";

pub(super) fn prepare(
    dst: &mut Object,
    fallback: &mut [f32; 4],
    has_local: bool,
    has_shared: bool,
) -> Result<Option<[[u8; 256]; 3]>> {
    let base = field::<[f32; 3]>(dst, "emissiveFactor")?.unwrap_or([0.; 3]);
    set(dst, "emissiveFactor", [1.; 3])?;
    fallback[..3].copy_from_slice(&base);
    if !has_local {
        return Ok(None);
    }
    let Some(mut extensions) = field::<Object>(dst, "extensions")? else {
        return Ok(None);
    };
    let Some(mut emission) = field::<Object>(&extensions, EXT)? else {
        return Ok(None);
    };
    let strength = field::<f32>(&emission, "emissiveStrength")?.unwrap_or(1.);
    if !strength.is_finite() || strength < 0. {
        return Err("UDIM 原材质的自发光强度无效".into());
    }
    if strength == 1. {
        return Ok(None);
    }
    let source = base.map(|v| if has_shared { strength * v } else { 0. });
    let peak = source.map(|v| v.max(1.));
    let gain = peak.into_iter().fold(1., f32::max);
    for k in 0..3 {
        fallback[k] = source[k] / peak[k];
    }
    set(dst, "emissiveFactor", peak.map(|v| v / gain))?;
    set(&mut emission, "emissiveStrength", gain)?;
    set(&mut extensions, EXT, emission)?;
    set(dst, "extensions", extensions)?;
    Ok((gain > 1.).then(|| {
        peak.map(|scale| std::array::from_fn(|i| SRGB_QUANTIZATION.byte(SRGB_BYTES[i] / scale)))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_hdr_component_does_not_reduce_the_other_channels_precision() -> Result<()> {
        let mut dst = object(json!({
            "extensions":{
                "KHR_materials_emissive_strength":{"emissiveStrength":4},
                "KHR_materials_ior":{"ior":1.23}
            },
            "emissiveFactor":[1,0.1,0.25]
        }))?;
        let mut factor = [1.; 4];
        let lut = prepare(&mut dst, &mut factor, true, true)?.unwrap();
        assert_eq!(factor, [1., 0.4, 1., 1.]);
        assert_eq!(
            required::<[f32; 3]>(&dst, "emissiveFactor")?,
            [1., 0.25, 0.25]
        );
        assert_eq!(lut[0][255], 137);
        for i in 0..256 {
            assert_eq!([lut[1][i], lut[2][i]], [i as u8; 2]);
        }
        let ext: Object = required(&dst, "extensions")?;
        assert_eq!(
            required::<Value>(&ext, "KHR_materials_ior")?,
            json!({"ior":1.23})
        );
        Ok(())
    }

    #[test]
    fn only_unpainted_tiles_depend_on_the_source_strength() -> Result<()> {
        for (strength, shared) in [(0., true), (0.25, true), (100., false)] {
            let mut dst = object(json!({
                "extensions":{"KHR_materials_emissive_strength":{"emissiveStrength":strength}},
                "emissiveFactor":[1,1,1]
            }))?;
            let mut factor = [1.; 4];
            assert!(prepare(&mut dst, &mut factor, true, shared)?.is_none());
            assert_eq!(factor[0], if shared { strength } else { 0. });
            let ext: Object = required(&dst, "extensions")?;
            let value: Object = required(&ext, EXT)?;
            assert_eq!(required::<f32>(&value, "emissiveStrength")?, 1.);
        }
        Ok(())
    }
}
