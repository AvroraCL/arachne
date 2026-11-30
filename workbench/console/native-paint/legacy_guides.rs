//! Produce legacy guide PNGs, depth tables and diagnostics from Blender faces.

use crate::document_png::encode_scanlines;
use crate::glb_registration::{field, set, Object};
use crate::glb_surface_cache::{member, read_json, stage, write_json, Guide, View};
use crate::legacy_glb::Design;
use crate::legacy_viewport::LegacyUvStreams;
use crate::registration_cache::{write_npz, CacheReader, NumericArray};
use crate::registration_guides::{rasterize, GuideCamera};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::fs::{self, File};
use std::io::BufWriter;
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Settings {
    resolution: usize,
    designs: IndexMap<String, Design>,
    guide: Guide,
    min_projection_cos: f64,
}

#[derive(Deserialize)]
struct Cameras {
    center: [f64; 3],
    views: IndexMap<String, Box<RawValue>>,
}

#[derive(Serialize)]
struct ViewReport<'a> {
    covered_pixels: usize,
    protected_visible_pixels: usize,
    receiver_hint_pixels: usize,
    visible_triangles: usize,
    triangles_crossing_frame: usize,
    raster_rule: &'static str,
    camera: &'a RawValue,
    flip_u: bool,
    flip_v: bool,
    warnings: Vec<&'static str>,
}

fn write_guide_image(path: &Path, side: usize, pixels: &[u8]) -> Result<()> {
    let mut info = png::Info::with_size(side as u32, side as u32);
    info.color_type = png::ColorType::Rgba;
    info.srgb = Some(png::SrgbRenderingIntent::AbsoluteColorimetric);
    info.source_gamma = info.gamma();
    info.source_chromaticities = info.chromaticities();
    info.pixel_dims = Some(png::PixelDimensions {
        xppu: 2834,
        yppu: 2834,
        unit: png::Unit::Meter,
    });
    let file = BufWriter::new(File::create(path)?);
    encode_scanlines(info, file, |output| {
        let mut row = vec![255; side * 4];
        for source in pixels.chunks_exact(side) {
            for (pixel, &gray) in row.chunks_exact_mut(4).zip(source) {
                pixel[..3].fill(gray);
            }
            output.write_all(&row)?;
        }
        Ok(())
    })?;
    Ok(())
}

pub fn build_legacy_guides(folder: &Path) -> Result<()> {
    stage("生成投影引导图")?;
    let settings: Settings = read_json(&folder.join("resolved_config.json"))?;
    let cameras: Cameras = read_json(&folder.join("cameras.json"))?;
    let intermediate = folder.join("guide-input.json");
    let mut report: Object = read_json(&intermediate)?;
    let streams = LegacyUvStreams::new(folder, "original");
    LegacyUvStreams::fill_report(
        &mut report,
        &streams.verify("生成引导图期间原 UV 发生变化")?,
    )?;
    let count: usize = field(&report, "triangles")?.ok_or("旧引导图缺少面数")?;
    let side = settings.resolution;
    let length = side
        .checked_mul(side)
        .filter(|_| side > 0 && u32::try_from(side).is_ok())
        .ok_or("旧引导图的尺寸无效")?;
    if length.checked_mul(8).is_none() || i32::try_from(count).is_err() {
        return Err("旧引导图的尺寸或面数无效".into());
    }
    let mut input = CacheReader::open(&folder.join("surfaces.npz"))?;
    let triangles = [Some(count), Some(3), Some(3)];
    let points = input.array::<[[f64; 3]; 3]>("positions", &triangles, 1)?;
    let shading = input.array::<[[f64; 3]; 3]>("shading_normals", &triangles, 1)?;
    let normals = input.array::<[f64; 3]>("polygon_normals", &[Some(count), Some(3)], 1)?;
    let protected = input.array::<u8>("protected", &[Some(count)], 1)?;
    let valid_uv = input.array::<u8>("uv_valid", &[Some(count)], 1)?;
    let power = settings.guide.facing_power;
    let mut views = IndexMap::new();
    for (name, options) in &settings.designs {
        let metadata = cameras.views.get(name).ok_or("旧引导图缺少投影相机")?;
        let view: View = serde_json::from_str(metadata.get())?;
        if view.span <= 0.0 {
            return Err("投影相机范围无效".into());
        }
        let camera = GuideCamera {
            center: cameras.center,
            right: view.right,
            up: view.up,
            direction: view.dir,
            location: view.cam_loc,
            span: view.span,
            power,
            cutoff: settings.min_projection_cos,
            flip_u: options.flip_u,
            flip_v: options.flip_v,
        };
        let raster = rasterize(
            &points, &shading, &normals, &protected, &valid_uv, &camera, side,
        )?;
        let target = folder.join(member(name)?);
        fs::create_dir(&target)?;
        for (name, pixels) in [
            "silhouette",
            "facing",
            "protected",
            "receiver",
            "layout_guide",
        ]
        .into_iter()
        .zip(raster.images.chunks_exact(length))
        {
            write_guide_image(&target.join(format!("{name}.png")), side, pixels)?;
        }
        let shape = [side, side];
        write_npz(
            &target.join("raster.npz"),
            [
                ("owner", NumericArray::new(&raster.owner, &shape)),
                ("depth", NumericArray::new(&raster.depth, &shape)),
            ]
            .into_iter()
            .map(Ok),
        )?;
        let mut visible = vec![false; count];
        let mut covered = 0;
        for &owner in raster.owner.iter().filter(|&&owner| owner >= 0) {
            visible[owner as usize] = true;
            covered += 1;
        }
        let count_plane = |plane| {
            raster.images[plane * length..(plane + 1) * length]
                .iter()
                .filter(|&&pixel| pixel != 0)
                .count()
        };
        let receivers = count_plane(3);
        let mut warnings = Vec::new();
        if covered == 0 {
            warnings.push("No visible pixels; check view and camera span");
        }
        if receivers == 0 {
            warnings.push("No eligible visible pixels; check normals and scope");
        }
        if raster.crossing != 0 {
            warnings.push("Some geometry is outside the image frame");
        }
        views.insert(
            name,
            ViewReport {
                covered_pixels: covered,
                protected_visible_pixels: count_plane(2),
                receiver_hint_pixels: receivers,
                visible_triangles: visible.into_iter().filter(|&visible| visible).count(),
                triangles_crossing_frame: raster.crossing,
                raster_rule:
                    "integer pixel grid / (resolution-1), first triangle wins equal-depth ties",
                camera: metadata,
                flip_u: options.flip_u,
                flip_v: options.flip_v,
                warnings,
            },
        );
        println!("saved view {name} {covered} pixels");
    }
    set(
        &mut report,
        "protected_triangles",
        protected.iter().filter(|&&v| v != 0).count(),
    )?;
    set(
        &mut report,
        "invalid_uv_triangles",
        valid_uv.iter().filter(|&&v| v == 0).count(),
    )?;
    set(
        &mut report,
        "facing_formula",
        "sRGB(abs(dot(normalized barycentric vertex normal, view.dir)) ** facing_power)",
    )?;
    set(&mut report, "facing_power", power)?;
    set(&mut report, "receiver_formula", "visible pixel AND valid 0-1 UV AND NOT protected AND polygon_normal.dot(view.dir)>0 AND >=min_projection_cos")?;
    set(&mut report, "limitations", [
        "Facing is orientation, not intrinsic curvature, lighting, or guaranteed distortion safety.",
        "Receiver is a pixel-visible hint; transfer uses face-center visibility and may reject additional points.",
        "Protected mask shows only visible geometry; shared-UV protection and UV conflicts remain transfer-stage checks.",
        "Vertex-averaged facing is illustrative and can smooth sharp features; flat polygon normals control eligibility.",
        "Raw meshes only; modifiers/instances are rejected. No cross-run cache reuse is implemented.",
    ])?;
    set(&mut report, "views", views)?;
    fs::remove_file(intermediate)?;
    streams.remove()?;
    write_json(&folder.join("report.json"), report)?;
    Ok(())
}
