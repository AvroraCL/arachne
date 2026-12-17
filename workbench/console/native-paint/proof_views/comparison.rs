//! Fast shape and material comparison. Both rows share coverage and interpolated normals.
use super::{dot, unit, Point, Result};
use crate::{
    glb_registration::{material_base, Object},
    registered_glb::RegisteredGlb,
    transfer::{decode_srgb64, encode_srgb},
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Comparison {
    pub(super) factors: HashMap<i32, [u8; 5]>,
    pub(super) maps: HashMap<i32, Vec<[u8; 2]>>,
}

impl Comparison {
    pub(super) fn new(
        model: &RegisteredGlb<'_>,
        slots: &HashMap<&str, i32>,
        doc: &Value,
    ) -> Result<Self> {
        #[derive(Deserialize)]
        struct Source {
            #[serde(default)]
            materials: Vec<Object>,
        }
        let source: Source = serde_json::from_slice(model.metadata)?;
        let mut comparison = Self::default();
        for (index, material) in source.materials.iter().enumerate() {
            let name = model.material_label(index as isize);
            let Some(&id) = slots.get(name) else { continue };
            let (base, rgb) = material_base(material)?;
            let overrides = &doc["paint"]["sourceMaterials"][name];
            let [r, g, b] = match overrides["color"].as_str() {
                None => rgb,
                Some(value) => {
                    let [r, g, b, _] = crate::part_scene::color(value)?;
                    [r, g, b].map(|v| (encode_srgb(v as f32) * 255.).round() as u8)
                }
            };
            let factor = |key: &str, default: f64| {
                (overrides[key].as_f64().unwrap_or(default) * 255.).round() as u8
            };
            comparison.factors.insert(
                id,
                [
                    r,
                    g,
                    b,
                    factor("metallic", base.metallic),
                    factor("roughness", base.roughness),
                ],
            );
        }
        Ok(comparison)
    }
}

// Direct GGX highlight with Schlick Fresnel and a soft ambient fill. The proof
// light is fixed in camera space, so a turn of the model never changes exposure.
pub(super) struct Light {
    eye: Point,
    key: Point,
    halfway: Point,
    fresnel: f64,
}
impl Light {
    pub(super) fn new(eye: Point, key: Point) -> Self {
        let halfway = unit(std::array::from_fn(|i| eye[i] + key[i]));
        Self {
            eye,
            key,
            halfway,
            fresnel: (1. - dot(eye, halfway).clamp(0., 1.)).powi(5),
        }
    }

    pub(super) fn pair(&self, normal: Point, material: [u8; 5]) -> [[u8; 3]; 2] {
        let n = unit(normal);
        let nv = dot(n, self.eye).clamp(0.001, 1.);
        let nl = dot(n, self.key).clamp(0., 1.);
        let nh = dot(n, self.halfway).clamp(0., 1.);
        let render = |[r, g, b, m, s]: [u8; 5]| {
            let metal = m as f64 / 255.;
            // A finite-width key light prevents subpixel glints at zero roughness.
            let rough = (s as f64 / 255.).max(0.22);
            let a2 = rough.powi(4);
            let d = a2 / (1. + nh * nh * (a2 - 1.)).powi(2);
            let k = (rough + 1.).powi(2) / 8.;
            let masking = |x: f64| x * (1. - k) + k;
            let highlight = d / (4. * masking(nv) * masking(nl));
            std::array::from_fn(|i| {
                let albedo = decode_srgb64([r, g, b][i] as f64 / 255.);
                let f0 = 0.04 * (1. - metal) + albedo * metal;
                let f = f0 + (1. - f0) * self.fresnel;
                let diffuse = albedo * (1. - metal) * (1. - f);
                let radiance =
                    0.24 * albedo + [1.0, 0.84, 0.66][i] * nl * (diffuse + f * highlight);
                (255. * encode_srgb((radiance / (1. + radiance)) as f32)).round() as u8
            })
        };
        [render([176, 176, 176, 0, 185]), render(material)]
    }
}

#[test]
fn clay_is_independent_of_metal_and_roughness() {
    let light = Light::new([0., 0., 1.], [0., 0., 1.]);
    let pair = |m, s| light.pair([0., 0., 1.], [65, 65, 65, m, s]);
    let a = pair(0, 85);
    let b = pair(255, 85);
    let c = pair(255, 190);
    assert_eq!(a[0], b[0]);
    assert_eq!(b[0], c[0]);
    assert_ne!(a[1], b[1]);
    assert!(b[1][0] > c[1][0]);
}
