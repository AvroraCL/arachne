//! Bake UV fills, image masks and their folders without a Python worker.
use crate::material_atlas::MaterialAtlas;
use crate::material_bake_output::{write_bake, Channel, Config, Inputs, Pixel, CHANNELS};
use crate::material_cache::{MaterialImage, MaterialImageCache};
use crate::material_mix::{pack_bake_pixels, FillBlend, FillSamples, WorkingPixel};
use crate::material_stack::{plan_bake, DRAW, GROUP, SKIP};
use crate::sampling::sample_material_fill;
use crate::transfer::decode_srgb64;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::Arc;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    cache_run: PathBuf,
    bundle: PathBuf,
    material: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Paint {
    base: Value,
    #[serde(default)]
    base_channels: Value,
    layers: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    source: Source,
    paint: Paint,
    assets: IndexMap<String, PathBuf>,
    #[serde(default)]
    render_view: bool,
    out: PathBuf,
    #[serde(flatten)]
    inputs: Inputs,
}

#[derive(Clone, Copy)]
enum ValueInput {
    Srgb([u8; 3]),
    Normal([u8; 3]),
    Scalar(f64),
}

fn channel_value(channel: &Channel, value: &Value) -> Result<ValueInput> {
    if channel.samples == 1 {
        return Ok(ValueInput::Scalar(
            value.as_f64().ok_or("材质通道数值无效")?,
        ));
    }
    let rgb = value
        .as_str()
        .and_then(|value| value.strip_prefix('#'))
        .filter(|rgb| rgb.len() == 6 && rgb.is_ascii())
        .ok_or("材质通道颜色无效")?;
    let pixel = [
        u8::from_str_radix(&rgb[..2], 16)?,
        u8::from_str_radix(&rgb[2..4], 16)?,
        u8::from_str_radix(&rgb[4..], 16)?,
    ];
    Ok(if channel.name == "normal" {
        ValueInput::Normal(pixel)
    } else {
        ValueInput::Srgb(pixel)
    })
}

fn srgb(pixel: [u8; 3]) -> [f64; 3] {
    pixel.map(|byte| decode_srgb64(f64::from(byte) / 255.0))
}

impl ValueInput {
    fn store_base(self, linear: &mut [f32], encoded: &mut [u8]) {
        match self {
            Self::Srgb(pixel) => {
                encoded.copy_from_slice(&pixel);
                linear.copy_from_slice(&srgb(pixel).map(|v| v as f32));
            }
            Self::Normal(pixel) => {
                encoded.copy_from_slice(&pixel);
                linear.copy_from_slice(&pixel.map(|v| f32::from(v) / 255.0));
            }
            Self::Scalar(value) => {
                encoded[0] = (value * 255.0).round_ties_even() as u8;
                linear[0] = value as f32;
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tiling {
    #[serde(rename = "repeat")]
    repeat_x: f64,
    repeat_y: Option<f64>,
    offset_x: f64,
    offset_y: f64,
    rotation: f64,
}

struct Layer {
    groups: Vec<usize>,
    opacity: f64,
    mask: Option<Arc<MaterialImage>>,
    mask_base: f32,
    tiling: Option<Tiling>,
    channels: Vec<Fill>,
}

struct Fill {
    constant: ValueInput,
    texture: Option<Arc<MaterialImage>>,
    blend: FillBlend,
}

fn sample<const C: usize>(
    image: &MaterialImage,
    uv: &[[f64; 2]],
    repeat: bool,
    srgb: bool,
) -> Result<Vec<[f64; C]>> {
    let (bytes, size) = image.bytes();
    sample_material_fill(bytes, size, uv, repeat, srgb).ok_or_else(|| "材质贴图坐标无效".into())
}

impl Layer {
    fn apply(&self, result: &mut [WorkingPixel], ids: &[isize], uv: &[[f64; 2]]) -> Result<()> {
        let weights = match &self.mask {
            Some(mask) => sample::<1>(mask, uv, false, false)?
                .into_iter()
                .map(|[value]| self.opacity * value)
                .collect(),
            None => vec![self.opacity * f64::from(self.mask_base); ids.len()],
        };
        let rotation = self.tiling.as_ref().map(|tile| {
            let (sin, cos) = tile.rotation.to_radians().sin_cos();
            (tile, cos, sin)
        });
        let mapped = rotation.map(|(tile, cos, sin)| {
            uv.iter()
                .map(|&[u, v]| {
                    let x = u - 0.5;
                    let y = v - 0.5;
                    [
                        (x * cos + y * sin) * tile.repeat_x + 0.5 + tile.offset_x,
                        (-x * sin + y * cos) * tile.repeat_y.unwrap_or(tile.repeat_x)
                            + 0.5
                            + tile.offset_y,
                    ]
                })
                .collect::<Vec<_>>()
        });
        let repeat = mapped.is_some();
        let uv = mapped.as_deref().unwrap_or(uv);
        for fill in &self.channels {
            let blend = &fill.blend;
            if let Some(texture) = &fill.texture {
                match fill.constant {
                    ValueInput::Scalar(_) => blend.apply(
                        result,
                        ids,
                        &weights,
                        FillSamples::Wide(&sample::<1>(texture, uv, repeat, false)?),
                        None,
                    ),
                    ValueInput::Srgb(_) | ValueInput::Normal(_) => blend.apply(
                        result,
                        ids,
                        &weights,
                        FillSamples::Wide(&sample::<3>(
                            texture,
                            uv,
                            repeat,
                            matches!(fill.constant, ValueInput::Srgb(_)),
                        )?),
                        None,
                    ),
                }
                continue;
            }
            match fill.constant {
                ValueInput::Scalar(value) if blend.plain_scalar() => {
                    blend.apply(result, ids, &weights, FillSamples::Wide(&[[value]]), None)
                }
                ValueInput::Scalar(value) => blend.apply(
                    result,
                    ids,
                    &weights,
                    FillSamples::Narrow(&[[value as f32]]),
                    Some(value),
                ),
                ValueInput::Normal(pixel) => blend.apply(
                    result,
                    ids,
                    &weights,
                    FillSamples::Narrow(&[pixel.map(|v| f32::from(v) / 255.0)]),
                    None,
                ),
                ValueInput::Srgb(pixel) => blend.apply(
                    result,
                    ids,
                    &weights,
                    FillSamples::Wide(&[srgb(pixel)]),
                    None,
                ),
            }
        }
        Ok(())
    }

    fn finish_group(
        &self,
        result: &mut [WorkingPixel],
        backdrop: &[WorkingPixel],
        uv: &[[f64; 2]],
    ) -> Result<()> {
        if let Some(mask) = &self.mask {
            for ((pixel, back), [coverage]) in result
                .iter_mut()
                .zip(backdrop)
                .zip(sample::<1>(mask, uv, false, false)?)
            {
                let amount = self.opacity * coverage;
                for (channel, &back) in pixel.iter_mut().zip(back) {
                    *channel = (f64::from(back) + f64::from(*channel - back) * amount) as f32;
                }
            }
        } else {
            let amount = self.opacity as f32 * self.mask_base;
            for (pixel, back) in result.iter_mut().zip(backdrop) {
                for (channel, &back) in pixel.iter_mut().zip(back) {
                    *channel = back + (*channel - back) * amount;
                }
            }
        }
        Ok(())
    }
}

struct Stack {
    layers: Vec<Option<Layer>>,
    fills: Vec<usize>,
    has_images: bool,
    linear_base: WorkingPixel,
    encoded_base: Pixel,
}

impl Stack {
    fn prepare(paint: Paint, assets: &IndexMap<String, PathBuf>) -> Result<Self> {
        let defaults: Value = serde_json::from_str(include_str!(
            "uv-selection-wasm/src/material_graph/catalog.json"
        ))?;
        let defaults = &defaults["channels"];
        let mut linear_base = [0.0; 14];
        let mut encoded_base = [0; 14];
        for c in &CHANNELS {
            let value = match paint.base.get(c.name) {
                Some(value) if paint.base_channels[c.name] != false => value,
                _ => &defaults[c.name]["value"],
            };
            let offsets = c.start..c.start + c.samples;
            channel_value(c, value)?.store_base(
                &mut linear_base[offsets.clone()],
                &mut encoded_base[offsets],
            );
        }
        let planned = plan_bake(Value::Array(paint.layers.clone()))?;
        let mut layers: Vec<Option<Layer>> = Vec::with_capacity(planned.len());
        let mut scopes: Vec<Vec<usize>> = Vec::with_capacity(planned.len());
        let mut fills = Vec::new();
        let mut has_images = false;
        let mut cache = MaterialImageCache::bake_cache();
        let mut image = |id: &Value, channels| -> Result<_> {
            if id.is_null() {
                return Ok(None);
            }
            let file = id
                .as_str()
                .and_then(|id| assets.get(id))
                .ok_or("材质图片依赖不存在")?;
            has_images = true;
            Ok(Some(cache.bake_image(file.clone(), channels)?))
        };
        for (index, (entry, plan)) in paint.layers.into_iter().zip(planned).enumerate() {
            if plan.action == SKIP {
                layers.push(None);
                scopes.push(Vec::new());
                continue;
            }
            if plan.effects != 0 || !matches!(entry["kind"].as_str(), Some("fill" | "group")) {
                return Err("原生填充烘焙不支持此图层".into());
            }
            let group = plan.action == GROUP;
            let mut groups = scopes
                .get(plan.scope_from as usize)
                .cloned()
                .unwrap_or_default();
            let opacity = entry["opacity"].as_f64().unwrap_or(1.0);
            let mask = if plan.mask_enabled {
                image(&entry["mask"], 1)?
            } else {
                None
            };
            let mask_base = if plan.mask_enabled {
                entry["maskBase"].as_f64().unwrap_or(1.0)
            } else {
                1.0
            };
            if group {
                if opacity != 1.0 || mask_base != 1.0 || mask.is_some() {
                    groups.push(index);
                }
                scopes.push(groups.clone());
            } else {
                debug_assert_eq!(plan.action, DRAW);
                scopes.push(Vec::new());
                fills.push(index);
            }
            let tiling: Option<Tiling> = serde_json::from_value(entry["tiling"].clone())?;
            let rotation = tiling.as_ref().and_then(|tile| {
                (tile.rotation != 0.0).then(|| {
                    let (sin, cos) = tile.rotation.to_radians().sin_cos();
                    [cos, sin]
                })
            });
            let mut channels = Vec::new();
            for (channel, &amount) in CHANNELS.iter().zip(&plan.channels) {
                if group || amount <= 0.0 {
                    continue;
                }
                let texture = image(&entry["maps"][channel.name], channel.samples as u8)?;
                let value = entry["values"]
                    .get(channel.name)
                    .unwrap_or(&defaults[channel.name]["value"]);
                let mode = if channel.name == "color" {
                    &entry["blend"]
                } else {
                    &entry["channelBlend"][channel.name]
                };
                let blend = FillBlend::new(
                    channel.start,
                    amount,
                    mode.as_str().unwrap_or("normal"),
                    if texture.is_some() && channel.name == "normal" {
                        rotation
                    } else {
                        None
                    },
                )?;
                channels.push(Fill {
                    constant: channel_value(channel, value)?,
                    texture,
                    blend,
                });
            }
            layers.push(Some(Layer {
                groups,
                opacity,
                mask,
                mask_base: mask_base as f32,
                tiling,
                channels,
            }));
        }
        Ok(Self {
            layers,
            fills,
            has_images,
            linear_base,
            encoded_base,
        })
    }

    fn tile(&self, uv: &[[f64; 2]], result: &mut [WorkingPixel]) -> Result<()> {
        result.fill(self.linear_base);
        let ids: Vec<_> = (0..result.len() as isize).collect();
        let mut groups: Vec<(usize, Vec<WorkingPixel>)> = Vec::new();
        let mut available = Vec::new();
        for target in self.fills.iter().map(Some).chain(std::iter::once(None)) {
            let layer = target.and_then(|index| self.layers[*index].as_ref());
            let next = layer.map_or(&[][..], |layer| &layer.groups);
            let shared = groups
                .iter()
                .zip(next)
                .take_while(|((group, _), target)| group == *target)
                .count();
            while groups.len() > shared {
                let (group, backdrop) = groups.pop().unwrap();
                self.layers[group]
                    .as_ref()
                    .unwrap()
                    .finish_group(result, &backdrop, uv)?;
                available.push(backdrop);
            }
            for &group in &next[shared..] {
                let mut backdrop: Vec<WorkingPixel> = available.pop().unwrap_or_default();
                backdrop.clear();
                backdrop.extend_from_slice(result);
                groups.push((group, backdrop));
            }
            if let Some(layer) = layer {
                layer.apply(result, &ids, uv)?;
            }
        }
        Ok(())
    }

    fn bake(&self, side: usize) -> Result<Vec<Pixel>> {
        if !self.has_images {
            let mut linear = [[0.0; 14]];
            self.tile(&[[0.0, 0.0]], &mut linear)?;
            let mut pixel = [[0; 14]];
            pack_bake_pixels(&linear, &mut pixel);
            return Ok(vec![pixel[0]; side * side]);
        }
        const TILE: usize = 32768;
        let mut pixels = vec![[0; 14]; side * side];
        let mut working = vec![[0.0; 14]; TILE];
        let edge = (side - 1) as f64;
        for (tile, out) in pixels.chunks_mut(TILE).enumerate() {
            let start = tile * TILE;
            let uv: Vec<_> = (start..start + out.len())
                .map(|index| {
                    [
                        (index % side) as f64 / edge,
                        1.0 - (index / side) as f64 / edge,
                    ]
                })
                .collect();
            let result = &mut working[..out.len()];
            self.tile(&uv, result)?;
            pack_bake_pixels(result, out);
        }
        Ok(pixels)
    }
}

pub fn bake_material_fills(config: &Path) -> Result<()> {
    let Job {
        source,
        paint,
        assets,
        render_view,
        out,
        mut inputs,
    } = serde_json::from_reader(BufReader::new(File::open(config)?))?;
    let step = if inputs.draft { 4 } else { 1 };
    let (side, masks) =
        MaterialAtlas::bake_masks(source.cache_run, source.bundle, source.material, step)?;
    let stack = Stack::prepare(paint, &assets)?;
    let pixels = stack.bake(side)?;
    inputs.asset_fingerprints = assets.into_keys().collect();
    write_bake(
        Config {
            out,
            render_view,
            base: stack.encoded_base,
            inputs,
        },
        [side, side],
        &pixels,
        None,
        masks.each_ref().map(Vec::as_slice),
    )
}
