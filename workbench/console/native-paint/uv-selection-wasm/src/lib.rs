//! Vector selection operations compiled to WebAssembly for the editor.

#![cfg(target_arch = "wasm32")]

use i_overlay::{
    core::{fill_rule::FillRule, overlay_rule::OverlayRule},
    float::overlay::FloatOverlay,
};
use serde::{Deserialize, Serialize};

#[path = "../../adjustment_hue.rs"]
mod adjustment_hue;
#[path = "../../box_pass.rs"]
mod box_pass;
#[path = "../../frame_nodes.rs"]
mod frame_nodes;
mod animation_composite;
#[path="../../matte_manifest.rs"]
mod matte_manifest;
mod animation_matte;
#[path = "../../adjustment_schema.rs"]
mod adjustment_schema;
#[path = "../../capacity.rs"]
mod capacity;
mod mesh_shading;
mod edit_atlas;
mod subdivision;
mod surface_cache;
#[path = "../../marking.rs"]
mod marking;

mod brush_library_preview;
mod material_sphere;
mod material_audit;
mod brush_binding;
#[path = "../../brush_tile_wire.rs"]
mod brush_tile_wire;
#[path = "../../brush_luminance.rs"]
mod brush_luminance;
mod canvas_coordinates;
mod clipboard;
mod clone_tool;
#[path = "../../curve_geometry.rs"]
mod curve_geometry;
mod curve_panel;
mod document;
mod document_command;
mod document_export;
mod drawing_image_import;
mod drawing_vector;
#[path = "../../pen_geometry.rs"]
mod pen_geometry;
mod drawing_layer_edit;
#[path = "../../pen_path.rs"]
mod pen_path;
mod pen_gesture;
mod pen_session;
#[path = "../../document_dimensions.rs"]
mod document_dimensions;
mod draft;
mod editor_project;
mod editor_targets;
mod image_editor_selection;
#[path = "../../drawing_blend_mode.rs"]
mod drawing_blend_mode;
mod drawing_mask;
mod mask_history;
mod drawing_validation;
mod drawing_stroke;
mod drawing_style;
mod drawing_adjustment;
mod edge_tool;
#[path = "../../text_bounds.rs"]
mod text_bounds;
#[path = "../../file_hash.rs"]
#[allow(dead_code)]
mod file_hash;
mod drawing_gestures;
mod drawing_panels;
mod drawing_comps;
mod fill_tool;
mod geometry_cache;
#[path = "../../model_surface_key.rs"]
mod model_surface_key;
#[path = "../../model_cache_report.rs"]
mod model_cache_report;
mod gradient_tool;
#[path = "../../legacy_viewport_key.rs"]
mod legacy_viewport_key;
mod job_submission;
#[path = "../../glb_writer.rs"]
mod glb_writer;
#[path = "../../gltf_input.rs"]
mod gltf_input;
#[path = "../../icc_upload.rs"]
mod icc_upload;
mod layer_batch;
mod layout;
mod layout_damage;
#[path = "../../live_textures.rs"]
mod live_textures;
#[path = "../../filter_footprint.rs"]
mod filter_footprint;
mod live_patch;
#[cfg(target_arch = "wasm32")]
mod live_transport;
mod live_windows;
mod material_graph;
mod material_delivery;
#[path = "../../render_material_plan.rs"]
mod render_material_plan;
mod paint_fingerprint;
mod thumbnail_preview;
mod material_stack;
#[path = "../../id_selection.rs"]
mod id_selection;
mod paint_stroke;
mod model_aliases;
mod model_binding;
#[path = "../../model_connectivity.rs"]
mod model_connectivity;
mod material_components;
mod material_preflight;
#[path = "../../material_resolution.rs"]
mod material_resolution;
mod model_bounds;
mod arrangement;
mod mesh_winding;
mod knife_screen;
mod geometry_mask_links;
mod model_tools;
mod loose_edges;
mod modifier_order;
mod geometry_nodes;
mod geometry_graph;
mod mesh_material;
mod model_state;
mod model_upload;
#[path = "../../mesh_vectors.rs"]
#[allow(dead_code)]
mod mesh_vectors;
#[path = "../../mesh_attribute.rs"]
mod mesh_attribute;
#[path = "../../mesh_position.rs"]
mod mesh_position;
mod model_gesture;
mod model_transform;
#[cfg(target_arch = "wasm32")]
#[path = "../../model_transform.rs"]
mod registered_model_transform;
mod model_normals;
mod edit_buffers;
mod viewport_cadence;
mod viewport_mesh;
mod viewport_overlap;
mod seam_topology;
mod skin_pose;
mod skin_weights;
mod model_position_read;
mod model_selection;
mod model_edit_selection;
#[path = "../../mesh_smoothing.rs"]
mod mesh_smoothing;
mod model_smoothing;
mod character;
mod model_visibility;
mod model_weld;
#[path = "../../model_matrix.rs"]
mod model_matrix;
mod move_source;
mod node_view;
mod node_wires;
mod opacity_plan;
mod opacity_shader;
#[path = "../../obj_input.rs"]
mod obj_input;
mod placement;
mod profile;
mod profile_gltf;
mod preview_request;
mod refinement_history;
mod render_appearance;
mod render_bookmarks;
#[path = "../../render_appearance_report.rs"]
mod render_appearance_report;
mod render_camera;
#[path = "../../render_camera_math.rs"]
mod render_camera_math;
#[path = "../../render_lighting.rs"]
mod render_light_rig;
mod render_lighting;
mod world;
mod panorama;
#[path = "../../render_region.rs"]
mod render_region;
#[path = "../../render_readback.rs"]
mod render_readback;
// Only the component formulas are needed by browser working colors.
#[allow(dead_code)]
#[path = "../../transfer.rs"]
mod transfer;
#[path = "../../working_display.rs"]
mod working_display;
mod working_colors;
#[path = "../../render_exr_spaces.rs"]
mod render_exr_spaces;
mod render_output;
#[path = "../../path_trace_delivery.rs"]
mod path_trace_delivery;
#[path = "../../png_header.rs"]
mod png_header;
mod render_options;
#[cfg(target_arch = "wasm32")]
mod job_views;
#[cfg(target_arch = "wasm32")]
mod project_dependencies;
mod render_preferences;
#[cfg(target_arch = "wasm32")]
#[path = "../../desktop_preferences.rs"]
mod desktop_preferences;
#[path = "../../animation.rs"]
mod animation;
#[path = "../../numeric_expression.rs"]
mod numeric_expression;
mod render_project;
mod render_texture_atlas;
mod trace_shader;
mod texture_page_budget;
mod texture_pages;
mod coat_profile;
mod path_brush;
mod udim_stroke;
mod udim_tip;
mod surface_quality;
mod ui_gesture;
mod render_visibility;
mod selection_command;
mod scene_outline;
mod uv_link;
mod uv_svg;
mod uv_mesh;
mod uv_atlas;
mod uv_space;
#[cfg(target_arch = "wasm32")]
mod search_filter;
mod selection_draft;
mod selection_path;
mod shape_tool;
mod source_materials;
#[cfg(target_arch = "wasm32")]
mod text_editor;
mod texture_sets;
#[path = "../../texture_presets.rs"]
mod texture_presets;
#[path = "../../texture_archive_plan.rs"]
mod texture_archive_plan;
mod stroke_command;
#[cfg(target_arch = "wasm32")]
mod archive_paint;
#[cfg(target_arch = "wasm32")]
#[path = "../../stroke_inflate.rs"]
mod stroke_inflate;
#[cfg(target_arch = "wasm32")]
#[path = "../../stroke_payload.rs"]
mod stroke_payload;
#[path = "../../stroke_format.rs"]
mod stroke_format;
mod stroke_queue;
mod stroke_storage;
mod surface_bindings;
mod vector_geometry;
mod viewport_navigation;
mod viewport_sampling;
mod viewport_uv_contact;
mod warp;
#[cfg(target_arch = "wasm32")]
mod menu_geometry;
#[cfg(target_arch = "wasm32")]
mod workspace_geometry;
mod workspace_persistence;
mod workspace_range;

type Point = [f64; 2];
type Ring = Vec<Point>;
type Regions = Vec<Vec<Ring>>;
const MAX_RINGS: usize = 64;
const MAX_POINTS: usize = 2048;
const MIN_EXTENT: f64 = 1.0 / 4096.0;
const INVALID: &str = "选区轮廓无效";

#[derive(Deserialize)]
struct Shape {
    rect: [f64; 4],
    polygon: Option<Ring>,
    regions: Option<Regions>,
    feather: Option<u16>,
}

#[derive(Deserialize)]
struct Transform {
    pivot: Point,
    offset: Point,
    scale: Point,
    angle: f64,
}

#[derive(Deserialize)]
struct Combination {
    previous: Shape,
    next: Shape,
    #[serde(rename = "nativeFrame")]
    native_frame: Option<[f64; 4]>,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Request {
    Add(Combination),
    Subtract(Combination),
    Intersect(Combination),
    Transform {
        shape: Shape,
        transform: Transform,
        frame: Option<[f64; 4]>,
        #[serde(default, rename = "nativeUV")]
        native_uv: bool,
    },
}

#[derive(Serialize)]
struct Selection {
    rect: [f64; 4],
    regions: Regions,
    #[serde(skip_serializing_if = "Option::is_none")]
    feather: Option<u16>,
}

fn rectangle([left, top, right, bottom]: [f64; 4]) -> Ring {
    vec![[left, top], [right, top], [right, bottom], [left, bottom]]
}

impl Shape {
    fn polygons(self) -> Result<Regions, &'static str> {
        let mut regions = self
            .regions
            .unwrap_or_else(|| vec![vec![self.polygon.unwrap_or_else(|| rectangle(self.rect))]]);
        if regions.iter().any(Vec::is_empty)
            || regions.iter().flatten().any(|ring| {
                ring.len() < 3
                    || ring
                        .iter()
                        .flatten()
                        .any(|&coordinate| !(0.0..=1.0).contains(&coordinate))
            })
        {
            return Err(INVALID);
        }
        // The nonzero rule combines overlapping regions while each inner
        // ring cuts a hole in its own outer boundary.
        for region in &mut regions {
            for (index, ring) in region.iter_mut().enumerate() {
                let area: f64 = ring
                    .iter()
                    .zip(ring.iter().cycle().skip(1))
                    .map(|(&[x, y], &[nx, ny])| x * ny - y * nx)
                    .sum();
                if (index == 0 && area < 0.) || (index != 0 && area > 0.) {
                    ring.reverse();
                }
            }
        }
        Ok(regions)
    }
}

impl Transform {
    fn apply(&self, regions: &mut Regions) -> Result<(), &'static str> {
        let [cx, cy] = self.pivot;
        let [dx, dy] = self.offset;
        let [sx, sy] = self.scale;
        let (sin, cos) = (self.angle * std::f64::consts::PI / 180.0).sin_cos();
        for point in regions.iter_mut().flatten().flatten() {
            let [x, y] = *point;
            let x = (x - cx) * sx;
            let y = (y - cy) * sy;
            *point = [cx + (x * cos - y * sin) + dx, cy + (x * sin + y * cos) + dy];
            if point
                .iter()
                .any(|&value| !value.is_finite() || value.abs() > 2_f64.powi(500))
            {
                return Err(INVALID);
            }
        }
        Ok(())
    }
}

fn checked_frame(bounds: [f64; 4]) -> Result<[f64; 4], &'static str> {
    if bounds.iter().any(|v| !(0.0..=1.0).contains(v))
        || bounds[0] >= bounds[2] || bounds[1] >= bounds[3]
    {
        return Err(INVALID);
    }
    Ok(bounds)
}

fn combine(input: Combination, rule: OverlayRule) -> Result<Option<Selection>, &'static str> {
    let previous = input.previous.polygons()?;
    let next = input.next.polygons()?;
    let mode = match input.native_frame {
        Some(bounds) => ClipMode::NativeRegion(checked_frame(bounds)?),
        None => ClipMode::Region,
    };
    clip(&previous, &next, rule, None, mode)
}

enum ClipMode {
    Region,
    NativeRegion([f64; 4]),
    Transform,
    NativeUV([f64; 4]),
}

fn clip(
    first: &Regions,
    second: &Regions,
    rule: OverlayRule,
    feather: Option<u16>,
    mode: ClipMode,
) -> Result<Option<Selection>, &'static str> {
    let mut overlay = FloatOverlay::<Point, i64>::from_subj_and_clip(first, second);
    let mut regions = overlay.overlay(rule, FillRule::NonZero);
    if regions.is_empty() {
        return Ok(None);
    }
    let mut bounds: [f64; 4] = [1., 1., 0., 0.];
    let mut rings = 0;
    let mut points = 0;
    for ring in regions.iter_mut().flatten() {
        rings += 1;
        points += ring.len();
        for point in ring {
            *point = point.map(|value| value.clamp(0., 1.));
            let [x, y] = *point;
            bounds = [
                bounds[0].min(x),
                bounds[1].min(y),
                bounds[2].max(x),
                bounds[3].max(y),
            ];
        }
    }
    let too_small = bounds[2] - bounds[0] < MIN_EXTENT || bounds[3] - bounds[1] < MIN_EXTENT;
    if too_small {
        match mode {
            ClipMode::Transform => return Ok(None),
            ClipMode::NativeUV(frame) | ClipMode::NativeRegion(frame) => {
                // A one-pixel line in an 8K image can be narrower than the
                // minimum edit rectangle. Pad the culling window only. Pixel
                // coverage, fills and erasure use the original vector rings.
                for i in 0..2 {
                    if bounds[i + 2] - bounds[i] >= MIN_EXTENT {
                        continue;
                    }
                    if frame[i + 2] - frame[i] < MIN_EXTENT {
                        return Ok(None);
                    }
                    let start = (bounds[i] / MIN_EXTENT).floor() * MIN_EXTENT;
                    let end = (bounds[i + 2] / MIN_EXTENT).ceil() * MIN_EXTENT;
                    bounds[i] = start.clamp(frame[i], frame[i + 2] - MIN_EXTENT);
                    bounds[i + 2] = end.clamp(frame[i] + MIN_EXTENT, frame[i + 2]);
                }
            }
            ClipMode::Region => {}
        }
    }
    if rings > MAX_RINGS || points > MAX_POINTS {
        return Err(if matches!(mode, ClipMode::Transform | ClipMode::NativeUV(_)) {
            "变换后的选区轮廓过于复杂"
        } else {
            "选区轮廓过于复杂，请减少套索节点或拆分操作"
        });
    }
    if too_small && matches!(mode, ClipMode::Region) {
        return Ok(None);
    }
    Ok(Some(Selection {
        rect: bounds,
        regions,
        feather: feather.filter(|&radius| radius != 0),
    }))
}

fn edit(request: Request) -> Result<Option<Selection>, &'static str> {
    match request {
        Request::Add(input) => combine(input, OverlayRule::Union),
        Request::Subtract(input) => combine(input, OverlayRule::Difference),
        Request::Intersect(input) => combine(input, OverlayRule::Intersect),
        Request::Transform { shape, transform, frame, native_uv } => {
            // The visible image may occupy only part of the UV editing grid.
            let bounds = checked_frame(frame.unwrap_or([0., 0., 1., 1.]))?;
            let feather = shape.feather;
            let mut regions = shape.polygons()?;
            transform.apply(&mut regions)?;
            let canvas = vec![vec![rectangle(bounds)]];
            let mode = if native_uv { ClipMode::NativeUV(bounds) } else { ClipMode::Transform };
            clip(&regions, &canvas, OverlayRule::Intersect, feather, mode)
        }
    }
}

mod wasm {
    use super::brush_library_preview;
    use super::{edit, gltf_input, layer_batch, material_graph, model_binding, obj_input, profile, profile_gltf, render_appearance, render_camera, render_lighting, render_options, render_texture_atlas, render_visibility, source_materials, Request, INVALID};
    use std::ptr::slice_from_raw_parts_mut;

    #[no_mangle]
    pub extern "C" fn allocate(length: usize) -> *mut u8 {
        Box::into_raw(vec![0_u8; length].into_boxed_slice()).cast::<u8>()
    }

    #[no_mangle]
    pub unsafe extern "C" fn release(pointer: *mut u8, length: usize) {
        drop(unsafe { Box::from_raw(slice_from_raw_parts_mut(pointer, length)) });
    }

    /// # Safety
    /// Buffer holds count writable, unassociated document RGBA pixels.
    #[no_mangle]
    pub unsafe extern "C" fn preview_channel(buffer: *mut u8, count: usize, index: usize) {
        if index >= 4 { return; }
        let pixels = unsafe { std::slice::from_raw_parts_mut(buffer.cast::<[u8; 4]>(), count) };
        for pixel in pixels {
            let byte = pixel[index];
            *pixel = [byte, byte, byte, 255];
        }
    }

    /// # Safety
    /// Input and output are disjoint buffers with one record per pixel.
    #[no_mangle]
    pub unsafe extern "C" fn copy_mask_pixels(
        input: *const u8, output: *mut u8, count: usize, stride: usize, rgba: bool,
    ) {
        let input = unsafe { std::slice::from_raw_parts(input, count * stride) };
        let records = input.chunks_exact(stride);
        if rgba {
            let output = unsafe { std::slice::from_raw_parts_mut(output.cast::<[u8; 4]>(), count) };
            for (record, pixel) in records.zip(output) {
                let gray = record[0];
                *pixel = [gray, gray, gray, 255];
            }
        } else {
            let output = unsafe { std::slice::from_raw_parts_mut(output, count) };
            for (record, pixel) in records.zip(output) {
                *pixel = record[0];
            }
        }
    }

    /// # Safety
    /// The name pointer addresses length UTF-8 bytes. An empty name selects the UV guide.
    #[no_mangle]
    pub unsafe extern "C" fn live_channel_format(
        name: *const u8, length: usize, outline: bool, out: &mut [u32; 4],
    ) {
        let bytes = unsafe { std::slice::from_raw_parts(name, length) };
        let channel = if bytes.is_empty() { None } else { std::str::from_utf8(bytes).ok() };
        *out = super::live_textures::channel_format(channel, outline);
    }

    /// # Safety
    /// Pixels and JSON occupy disjoint allocated ranges.
    #[no_mangle]
    pub unsafe extern "C" fn preview_mesh_ids(pixels: *mut [u8;4], count: usize, params: *const u8, len: usize) -> bool {
        let bytes = unsafe { std::slice::from_raw_parts(params, len) };
        let Ok((colors,tolerance)) = serde_json::from_slice::<(Vec<String>,u8)>(bytes) else { return false };
        let Ok(ids) = super::id_selection::Selection::new(&colors,tolerance) else { return false };
        for pixel in unsafe { std::slice::from_raw_parts_mut(pixels,count) } {
            let level=ids.mask(*pixel);
            *pixel=[level,level,level,255];
        }
        true
    }

    /// # Safety
    /// The buffer is a complete 15-byte-per-pixel material preview.
    #[no_mangle]
    pub unsafe extern "C" fn material_histogram(pointer: *const u8, length: usize, offset: usize, width: usize, linearize: bool) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::material_stack::histogram(bytes, offset, width, linearize))
    }

    #[no_mangle]
    pub extern "C" fn sample_live_material_values(
        stride: usize, dx: f64, dy: f64, records: &[[u8; 15]; 4],
    ) -> u64 {
        reply(&super::live_textures::sample_values(stride, dx, dy, records))
    }

    /// # Safety
    /// Pixels must be writable for count RGBA entries.
    #[no_mangle]
    pub unsafe extern "C" fn selection_brush_mask(pixels: *mut [u8; 4], count: usize) -> bool {
        brush_library_preview::selection_tip(unsafe { std::slice::from_raw_parts_mut(pixels, count) })
    }

    /// # Safety
    /// The pixel and coverage buffers are disjoint and hold count entries.
    #[no_mangle]
    pub unsafe extern "C" fn brush_library_asset(
        pixels: *const [u8; 4], count: usize, output: *mut u8, tip: bool,
    ) {
        let pixels = unsafe { std::slice::from_raw_parts(pixels, count) };
        let output = unsafe { std::slice::from_raw_parts_mut(output, count) };
        if tip {
            brush_library_preview::tip_coverage(pixels, output);
        } else {
            brush_library_preview::texture_coverage(pixels, output);
        }
    }

    /// # Safety
    /// Tip and texture contain whole rows, with lengths zero when absent.
    /// All buffers are disjoint and have the sizes required by the preview.
    #[no_mangle]
    pub unsafe extern "C" fn render_brush_library_preview(
        settings: &[f64; 9],
        tip: *const u8, tip_length: usize, tip_width: usize,
        texture: *const u8, texture_length: usize, texture_width: usize,
        output: &mut [[u8; 4]; brush_library_preview::PIXELS],
    ) {
        let coverage = |pointer, length, width| {
            (length > 0).then(|| brush_library_preview::Coverage {
                pixels: unsafe { std::slice::from_raw_parts(pointer, length) },
                width,
            })
        };
        brush_library_preview::raster(
            *settings,
            coverage(tip, tip_length, tip_width),
            coverage(texture, texture_length, texture_width),
            output,
        );
    }

    #[no_mangle]
    pub unsafe extern "C" fn new_curve_session(pointer: *const u8, length: usize) -> *mut super::curve_panel::Session {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::curve_panel::Session::open(bytes)
            .map_or(std::ptr::null_mut(), |session| Box::into_raw(Box::new(session)))
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_curve_session(session: *mut super::curve_panel::Session) {
        drop(unsafe { Box::from_raw(session) });
    }

    #[no_mangle]
    pub unsafe extern "C" fn edit_curve_session(
        session: &mut super::curve_panel::Session, pointer: *const u8, length: usize,
    ) -> u32 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        session.edit(bytes)
    }

    #[no_mangle]
    pub extern "C" fn view_curve_session(session: &super::curve_panel::Session) -> u64 {
        reply(&session.view())
    }

    #[no_mangle]
    pub extern "C" fn preview_curve_session(session: &super::curve_panel::Session) -> u64 {
        reply(session.curves())
    }

    #[no_mangle]
    pub extern "C" fn finish_curve_session(session: &mut super::curve_panel::Session, commit: bool) -> u64 {
        session.finish(commit).map_or(0, reply)
    }

    /// # Safety
    /// The buffer contains the raw histogram reply.
    #[no_mangle]
    pub unsafe extern "C" fn image_histogram_paths(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::curve_panel::histogram(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn edit_selection(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let result = serde_json::from_slice::<Request>(bytes)
            .map_err(|_| INVALID)
            .and_then(edit);
        match result {
            Ok(selection) => reply(&selection),
            Err(error) => reply(&serde_json::json!({ "error": error })),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_layer_stack(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&layer_batch::plan(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn uv_svg_paths(pointer: *const u8, length: usize, header: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let Some((options, edges)) = bytes.split_at_checked(header) else { return 0 };
        match super::uv_svg::paths(options, edges) {
            Ok(paths) => reply_bytes(paths),
            Err(message) => reply(&serde_json::json!({"error":message})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn uv_selection_link(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::uv_link::process(bytes))
    }

    /// Caller reserves the input followed by the padded encoded length.
    #[no_mangle]
    pub unsafe extern "C" fn encode_base64(pointer: *mut u8, length: usize, capacity: usize) -> usize {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let bytes = unsafe { std::slice::from_raw_parts_mut(pointer, capacity) };
        let Some((src, dst)) = bytes.split_at_mut_checked(length) else { return 0; };
        STANDARD.encode_slice(src, dst).unwrap_or(0)
    }

    #[no_mangle]
    pub unsafe extern "C" fn skin_weights(pointer: *const f64, length: usize, action: u32, count: usize, bones: usize) -> u64 {
        let data = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::skin_weights::process(data, action, count, bones) {
            Ok(bytes) => reply_bytes(bytes),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    /// Caller provides an aligned array of f32 bit patterns and u32 indices.
    #[no_mangle]
    pub unsafe extern "C" fn uv_mesh_columns(
        pointer: *const u32, length: usize, vertices: usize, corners: usize, flags: u32,
    ) -> u64 {
        let words = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::uv_mesh::wire::pack(words, vertices, corners, flags) {
            Ok(data) => reply_bytes(data),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn uv_mesh_topology(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::uv_mesh::process(bytes))
    }

    #[cfg(target_arch = "wasm32")]
    #[no_mangle]
    pub unsafe extern "C" fn packed_uv_atlas(pointer: *const u8, length: usize, header: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::uv_atlas::wire::pack(bytes,header) {
            Ok(data) => reply_bytes(data),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn uv_atlas(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::uv_atlas::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn inspect_uv(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::uv_atlas::diagnostics::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_scene_outline(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::scene_outline::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_smart_material(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply_bytes(layer_batch::plan_smart_material(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn apply_material_layers(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply_bytes(layer_batch::apply_material_layers(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn edit_image_document(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::document_command::process(bytes))
    }

    #[no_mangle]
    pub extern "C" fn image_document_limit() -> usize {
        super::document_command::LIMIT
    }

    #[no_mangle]
    pub unsafe extern "C" fn edit_drawing_mask(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::drawing_mask::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn edit_drawing_stroke(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::drawing_stroke::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_drawing_documents(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::drawing_validation::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_drawing_strokes(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::drawing_validation::strokes::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn material_stack_schema() -> u64 {
        reply(super::material_stack::schema())
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_material_stack(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::material_stack::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_texture_sets(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::texture_sets::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_material_delivery(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::material_delivery::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_paint_fingerprint(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::paint_fingerprint::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_path_trace_delivery(pointer: *const u8, length: usize, request_length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let (request, header) = bytes.split_at(request_length);
        reply(&super::path_trace_delivery::process(request, header))
    }

    #[no_mangle]
    pub extern "C" fn texture_preset_catalog() -> u64 {
        reply(super::texture_presets::catalog())
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_paint_stroke(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::paint_stroke::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_arrangement(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::arrangement::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn geometry_fields(pointer: *const u8, length: usize, header: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::geometry_graph::packed(bytes, header) {
            Ok(data) => reply_bytes(data),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn geometry_instances(pointer: *const u8, length: usize, header: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::geometry_graph::instances(bytes, header) {
            Ok(data) => reply_bytes(data),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn geometry_graph(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::geometry_graph::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn geometry_nodes(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::geometry_nodes::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn modifier_order(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::modifier_order::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn loose_edges(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::loose_edges::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn model_tools(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::model_tools::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn knife_through(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::knife_screen::through(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn knife_screen(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::knife_screen::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_mesh_faces(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::mesh_winding::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_mesh_material(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::mesh_material::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn layout_marking(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let result = serde_json::from_slice(bytes)
            .map_err(|e| e.to_string())
            .and_then(|request| super::marking::layout(&request));
        reply(&result.unwrap_or_else(|error| serde_json::json!({"error":error})))
    }

    #[no_mangle]
    pub unsafe extern "C" fn convert_marking_units(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let result = serde_json::from_slice::<serde_json::Value>(bytes)
            .map_err(|e| e.to_string())
            .and_then(|v| super::marking::convert_units(&v["request"], &v["unit"]));
        reply(&result.unwrap_or_else(|error| serde_json::json!({"error":error})))
    }

    #[no_mangle]
    pub unsafe extern "C" fn restore_archived_paint(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::archive_paint::restore(bytes) {
            Ok(paint) => reply_bytes(paint),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_stroke_storage(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::stroke_storage::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_saved_warp(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&serde_json::from_slice(bytes).is_ok_and(|value| super::warp::valid_saved_warp(&value)))
    }

    #[no_mangle]
    pub unsafe extern "C" fn edit_warp_mesh(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::warp::edit_mesh(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn new_image_warp(pointer: *const u8, length: usize) -> *mut super::warp::session::Session {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::warp::session::Session::open(bytes)
            .map_or(std::ptr::null_mut(), |draft| Box::into_raw(Box::new(draft)))
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_image_warp(draft: *mut super::warp::session::Session) {
        drop(unsafe { Box::from_raw(draft) });
    }

    #[no_mangle]
    pub extern "C" fn image_warp_view(draft: &super::warp::session::Session) -> u64 {
        reply(&draft.view())
    }

    #[no_mangle]
    pub unsafe extern "C" fn image_warp_command(
        draft: &mut super::warp::session::Session, pointer: *const u8, length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match draft.command(bytes) {
            Ok(view) => reply(&view),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    #[no_mangle]
    pub extern "C" fn move_image_warp(draft: &mut super::warp::session::Session, x: f64, y: f64, shift: bool) -> u64 {
        draft.move_drag([x, y], shift);
        reply(&draft.view())
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_drawing_style(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::drawing_style::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_drawing_adjustment(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::drawing_adjustment::process(bytes))
    }

    #[no_mangle]
    pub extern "C" fn text_paragraph_origin(outline: f64, blur: f64, x: f64, y: f64, out: &mut [f64; 2]) {
        let margin = outline + 2.0;
        *out = [x, y].map(|offset| margin + super::text_bounds::shadow_outsets(blur, offset)[0]);
    }

    #[no_mangle]
    pub unsafe extern "C" fn new_canvas_text(pointer: *const u8, length: usize) -> *mut super::text_editor::Draft {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::text_editor::Draft::open(bytes)
            .map_or(std::ptr::null_mut(), |draft| Box::into_raw(Box::new(draft)))
    }

    #[no_mangle]
    pub unsafe extern "C" fn canvas_text_command(draft: &mut super::text_editor::Draft, pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&draft.command(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_canvas_text(draft: *mut super::text_editor::Draft) {
        drop(unsafe { Box::from_raw(draft) });
    }

    #[no_mangle]
    pub extern "C" fn drawing_layer_defaults() -> u64 {
        reply(&super::drawing_layer_edit::defaults())
    }

    #[no_mangle]
    pub unsafe extern "C" fn edit_drawing_layer(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::drawing_layer_edit::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_pen_path(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&serde_json::from_slice::<super::pen_path::PenPath>(bytes).is_ok_and(|path| path.valid()))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_image_gradient(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::gradient_tool::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn new_gradient_draft(pointer: *const u8, length: usize) -> *mut super::gradient_tool::Draft {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::gradient_tool::Draft::open(bytes)
            .map_or(std::ptr::null_mut(), |draft| Box::into_raw(Box::new(draft)))
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_gradient_draft(draft: *mut super::gradient_tool::Draft) {
        drop(unsafe { Box::from_raw(draft) });
    }

    #[no_mangle]
    pub extern "C" fn gradient_draft_view(draft: &super::gradient_tool::Draft) -> u64 {
        reply(&draft.view())
    }

    #[no_mangle]
    pub extern "C" fn move_gradient_draft(draft: &mut super::gradient_tool::Draft, x: f64, y: f64, snap: bool) -> u64 {
        draft.move_handle([x, y], snap);
        reply(&draft.view())
    }

    #[no_mangle]
    pub extern "C" fn gradient_draft_operation(draft: &super::gradient_tool::Draft, commit: bool) -> u64 {
        draft.operation(commit).map_or(0, |operation| reply(&operation))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_image_fill(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::fill_tool::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_clipboard_edit(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::clipboard::plan(bytes) {
            Ok(result) => reply(&result),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn clipboard_png_size(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::clipboard::png_size(bytes) {
            Ok(result) => reply(&result),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_drawing_vector(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::drawing_vector::plan(bytes) {
            Ok(result) => reply(&result),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn inspect_drawing_image(
        pointer: *const u8, length: usize, file_length: usize, preserve_profile: bool,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::drawing_image_import::inspect(bytes, file_length, preserve_profile) {
            Ok(result) => reply(&result),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub extern "C" fn supported_drawing_image_size(width: u32, height: u32) -> bool {
        super::drawing_image_import::supported_size(width, height)
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_image_clone(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::clone_tool::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_edge_inspection(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::edge_tool::inspection(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn new_image_edge(
        pointer: *const u8, length: usize,
    ) -> *mut super::edge_tool::EdgeStroke {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::edge_tool::EdgeStroke::start(bytes).map_or(std::ptr::null_mut(), |stroke|
            Box::into_raw(Box::new(stroke)))
    }

    #[no_mangle]
    pub extern "C" fn image_edge_operation(state: &super::edge_tool::EdgeStroke) -> u64 {
        reply(state)
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_image_edge(state: *mut super::edge_tool::EdgeStroke) {
        drop(unsafe { Box::from_raw(state) });
    }

    #[no_mangle]
    pub extern "C" fn new_refinement_history() -> *mut super::refinement_history::History {
        Box::into_raw(Box::new(super::refinement_history::History::default()))
    }

    #[no_mangle]
    pub extern "C" fn reset_refinement_history(state: &mut super::refinement_history::History) {
        state.reset();
    }

    #[no_mangle]
    pub unsafe extern "C" fn command_refinement_history(
        state: &mut super::refinement_history::History, pointer: *const u8, length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match state.command(bytes) {
            Ok(result) => reply(&result),
            Err(_) => reply(&serde_json::json!({"error":"局部修边历史数据无效"})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_refinement_history(state: *mut super::refinement_history::History) {
        drop(unsafe { Box::from_raw(state) });
    }

    use super::animation::preview::Preview;

    #[no_mangle]
    pub unsafe extern "C" fn gpu_surface_plan(
        ptr: *const f64, length: usize, vertices: usize, corners: usize,
        bones: usize, edits: usize, mode: u32,
    ) -> u64 {
        let data = unsafe { std::slice::from_raw_parts(ptr, length) };
        super::subdivision::gpu_surface::build(data, vertices, corners, bones, edits, mode)
            .map_or(0, reply_bytes)
    }

    #[no_mangle]
    pub unsafe extern "C" fn open_motion(pointer: *const u8, length: usize) -> *mut Preview {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        Preview::open(bytes).map_or(std::ptr::null_mut(), |state| Box::into_raw(Box::new(state)))
    }

    #[no_mangle]
    pub unsafe extern "C" fn slide_motion(
        state: &mut Preview, pointer: *const f64, length: usize,
    ) -> bool {
        let rows = unsafe { std::slice::from_raw_parts(pointer, length) };
        state.slide(rows).is_some()
    }

    #[no_mangle]
    pub extern "C" fn curve_window(
        state: &Preview, axis: usize, count: u32, first: f64, last: f64,
    ) -> u64 {
        state.curve(axis, count, first, last).map_or(0, reply_bytes)
    }

    #[no_mangle]
    pub unsafe extern "C" fn sparse_curve_window(
        state: &mut Preview, axis: usize, count: u32, first: f64, last: f64,
        pointer: *const f64, length: usize,
    ) -> u64 {
        let masks = unsafe { std::slice::from_raw_parts(pointer, length) };
        state.sparse_curve(axis, count, first, last, masks).map_or(0, reply_bytes)
    }

    #[no_mangle]
    pub unsafe extern "C" fn bake_window(state: &Preview, start: u32, count: u32) -> u64 {
        match state.bake(start, count) {
            Ok(value) => reply_bytes(value),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn sample_motion(
        state: &mut Preview, frame: f64, pointer: *const u8, length: usize,
    ) -> u64 {
        let bytes = if length == 0 { &[] } else { unsafe { std::slice::from_raw_parts(pointer, length) } };
        state.sample(frame, bytes).map_or(0, reply_bytes)
    }

    #[no_mangle]
    pub unsafe extern "C" fn close_motion(state: *mut Preview) {
        if !state.is_null() { drop(unsafe { Box::from_raw(state) }); }
    }

    #[no_mangle]
    pub unsafe extern "C" fn new_render_preferences(
        pointer: *const u8, length: usize,
    ) -> *mut super::render_preferences::Session {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::render_preferences::Session::open(bytes)
            .map_or(std::ptr::null_mut(), |state| Box::into_raw(Box::new(state)))
    }

    #[no_mangle]
    pub unsafe extern "C" fn command_render_preferences(
        state: &mut super::render_preferences::Session, pointer: *const u8, length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match state.command(bytes) {
            Ok(result) => reply(&result),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_render_preferences(state: *mut super::render_preferences::Session) {
        drop(unsafe { Box::from_raw(state) });
    }

    #[no_mangle]
    pub unsafe extern "C" fn average_image_sample(pointer: *const [u8; 4], count: usize) -> u64 {
        if !(1..=10201).contains(&count) { return 0; }
        let pixels = unsafe { std::slice::from_raw_parts(pointer, count) };
        let [r, g, b, a] = super::drawing_gestures::average(pixels);
        format_image_sample(r, g, b, a)
    }

    #[no_mangle]
    pub extern "C" fn format_image_sample(red: u8, green: u8, blue: u8, alpha: u8) -> u64 {
        if alpha == 0 {
            return 0;
        }
        reply(&format!("#{red:02x}{green:02x}{blue:02x}"))
    }

    #[no_mangle]
    pub unsafe extern "C" fn new_image_shape(
        pointer: *const u8, length: usize,
    ) -> *mut super::shape_tool::ShapeDraft {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::shape_tool::ShapeDraft::start(bytes).map_or(std::ptr::null_mut(), |draft|
            Box::into_raw(Box::new(draft)))
    }

    #[no_mangle]
    pub extern "C" fn image_shape_operation(state: &super::shape_tool::ShapeDraft) -> u64 {
        state.operation().map_or(0, |operation| reply(&operation))
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_image_shape(state: *mut super::shape_tool::ShapeDraft) {
        drop(unsafe { Box::from_raw(state) });
    }

    #[no_mangle]
    pub extern "C" fn new_image_pen() -> *mut super::pen_session::PenSession {
        Box::into_raw(Box::new(super::pen_session::PenSession::default()))
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_image_pen(state: *mut super::pen_session::PenSession) {
        drop(unsafe { Box::from_raw(state) });
    }

    #[no_mangle]
    pub unsafe extern "C" fn image_pen_command(
        state: &mut super::pen_session::PenSession, pointer: *const u8, length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&state.command(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_material_graph(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&material_graph::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_paint_materials(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::material_graph::paint::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_project_library(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&material_graph::library::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn build_profile_meshes(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        profile_reply(profile::generate(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn build_profile_glb(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        profile_reply(profile_gltf::export(bytes))
    }

    #[no_mangle]
    pub extern "C" fn model_upload_limit() -> usize {
        crate::capacity::workbench_limit(1, 0)
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_file_upload(pointer: *const u8, length: usize) -> u64 {
        reply(&crate::model_upload::process(unsafe { std::slice::from_raw_parts(pointer, length) }))
    }

    #[no_mangle]
    pub unsafe extern "C" fn inspect_gltf(pointer: *const u8, length: usize, names_len: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let Some((header, document)) = bytes.split_at_checked(names_len) else {
            return reply(&serde_json::json!({ "error": "glTF 配套文件清单无效" }));
        };
        let result = serde_json::from_slice::<Option<Vec<gltf_input::Attachment>>>(header)
            .map_err(|_| "glTF 配套文件清单无效".to_string())
            .and_then(|names| gltf_input::inspect(document, names.as_deref()));
        match result {
            Ok(materials) => reply(&materials),
            Err(error) => reply(&serde_json::json!({ "error": error })),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_render_visibility(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match render_visibility::process(bytes) {
            Ok(flags) => reply(&serde_json::json!({"visibility": flags})),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_selection_command(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::selection_command::valid(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_selection_edit(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::selection_command::validate_edit(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_source_materials(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match source_materials::process(bytes) {
            Ok(result) => reply(&result),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    /// # Safety
    /// Input is readable for length initialized bytes.
    #[no_mangle]
    pub unsafe extern "C" fn process_desktop_preferences(pointer: *const u8, length: usize) -> u64 {
        let input = unsafe { std::slice::from_raw_parts(pointer, length) };
        let parsed = serde_json::from_slice::<(&str, serde_json::Value)>(input);
        match parsed {
            Ok((operation, value)) => match crate::desktop_preferences::normalize(operation, &value) {
                Ok(value) => reply(&serde_json::json!({"value": value})),
                Err(error) => reply(&serde_json::json!({"error":error})),
            },
            Err(_) => reply(&serde_json::json!({"error":"本机工作区设置请求无效"})),
        }
    }

    /// # Safety
    /// Input is readable for length initialized bytes.
    #[no_mangle]
    pub unsafe extern "C" fn process_workspace_geometry(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match crate::workspace_geometry::process(bytes) {
            Ok(result) => reply(&serde_json::json!({"value": result})),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_workspace_persistence(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::workspace_persistence::process(bytes))
    }

    /// # Safety
    /// Input is readable for length initialized bytes.
    #[no_mangle]
    pub unsafe extern "C" fn edit_desktop_layout(
        state: &mut super::workspace_persistence::LayoutSync,
        pointer: *const u8,
        length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&state.edit(bytes))
    }

    /// # Safety
    /// Input is readable for length initialized bytes.
    #[no_mangle]
    pub unsafe extern "C" fn process_search_filter(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match crate::search_filter::process(bytes) {
            Ok(result) => reply(&result),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn bake_motion(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match crate::animation::Clip::bake_motion(bytes) {
            Ok(value) => reply_bytes(value),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_render_options(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match render_options::process(bytes) {
            Ok(value) => reply(&super::render_project::field_value("value", value)),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_viewport_sampling(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::viewport_sampling::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn project_dependencies(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::project_dependencies::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_job_views(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::job_views::process(bytes))
    }

    #[no_mangle]
    pub extern "C" fn icc_upload_limit() -> usize {
        crate::icc_upload::UPLOAD_LIMIT
    }

    /// # Safety
    /// `pointer` must address `length` bytes, including the JSON report of the full file size.
    #[no_mangle]
    pub unsafe extern "C" fn check_icc_upload(pointer: *const u8, length: usize, request_length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let mode = serde_json::from_slice::<u64>(&bytes[..request_length])
            .map_err(|_| "ICC 文件标识或长度无效")
            .and_then(|size| crate::icc_upload::output_mode(&bytes[request_length..], size));
        match mode {
            Ok(mode) => reply(&mode),
            Err(error) => reply(&serde_json::json!({ "error": error })),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_document_export(pointer: *const u8, length: usize, request_length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let (request, header) = bytes.split_at(request_length);
        reply(&crate::document_export::plan(request, header))
    }

    #[no_mangle]
    pub unsafe extern "C" fn drawing_panel_plan(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::drawing_panels::plan(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_working_color(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::working_colors::process(bytes) {
            Ok(value) => reply(&serde_json::json!({"value": value})),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_image_opacity(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::opacity_plan::plan(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_image_live_patch(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::live_patch::plan(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_image_frame_handoff(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::live_patch::handoff(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_live_frame_request(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::live_patch::frame_request(bytes))
    }

    #[no_mangle]
    pub extern "C" fn new_live_transport() -> *mut super::live_transport::Transport {
        Box::into_raw(Box::new(super::live_transport::Transport::default()))
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_live_transport(transport: *mut super::live_transport::Transport) {
        drop(unsafe { Box::from_raw(transport) });
    }

    #[no_mangle]
    pub extern "C" fn live_transport_group(transport: &mut super::live_transport::Transport) -> u32 {
        transport.next()
    }

    #[no_mangle]
    pub extern "C" fn live_transport_slot(transport: &super::live_transport::Transport, slot: u32) -> u32 {
        transport.slot(slot)
    }

    #[no_mangle]
    pub extern "C" fn submit_live_transport(transport: &mut super::live_transport::Transport, group: u32, detail: bool) -> u64 {
        transport.submit(group, detail)
    }

    #[no_mangle]
    pub extern "C" fn take_fast_live_transport(transport: &mut super::live_transport::Transport) -> u32 {
        transport.take_fast()
    }

    #[no_mangle]
    pub extern "C" fn finish_live_transport(transport: &mut super::live_transport::Transport, id: u32) {
        transport.finish(id);
    }

    #[no_mangle]
    pub extern "C" fn drop_pending_live_transport(transport: &mut super::live_transport::Transport) -> u32 {
        transport.drop_pending()
    }

    #[no_mangle]
    pub extern "C" fn retire_fast_live_transport(transport: &mut super::live_transport::Transport, group: u32) -> u64 {
        transport.retire_fast(group)
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_image_move_run(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::live_patch::move_run(bytes))
    }

    #[no_mangle]
    pub extern "C" fn image_layout_properties() -> u64 {
        reply(&super::layout_damage::PROPERTIES)
    }

    #[no_mangle]
    pub unsafe extern "C" fn find_saved_layout_change(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::layout_damage::saved_change(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_image_layout_damage(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::layout_damage::plan(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_image_alignment(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::layout::alignment(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_image_move_source(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::move_source::plan(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn summarize_move_strokes(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::move_source::summarize_strokes(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn new_move_frame_plan(pointer: *const u8, length: usize) -> *mut super::move_source::frame::Planner {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::move_source::frame::Planner::open(bytes)
            .map_or(std::ptr::null_mut(), |planner| Box::into_raw(Box::new(planner)))
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_move_frame_plan(planner: *mut super::move_source::frame::Planner) {
        drop(unsafe { Box::from_raw(planner) });
    }

    #[no_mangle]
    pub extern "C" fn move_frame_painted(planner: &mut super::move_source::frame::Planner, part: usize, bounds: &[f64; 4]) {
        planner.painted(part, bounds.map(|number| number as i32));
    }

    #[no_mangle]
    pub unsafe extern "C" fn move_frame_front_ready(planner: &mut super::move_source::frame::Planner, pointer: *const u8, length: usize) {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        if let Ok(layer) = std::str::from_utf8(bytes) {
            planner.ready(layer);
        }
    }

    #[no_mangle]
    pub extern "C" fn move_frame_ready_for_repeat(planner: &super::move_source::frame::Planner) -> bool {
        planner.ready_for_repeat()
    }

    #[no_mangle]
    pub extern "C" fn move_frame_waiting_for_front(planner: &super::move_source::frame::Planner, dx: f64, dy: f64) -> bool {
        planner.waiting_for_front([dx, dy])
    }

    #[no_mangle]
    pub extern "C" fn plan_move_frame(planner: &super::move_source::frame::Planner, dx: f64, dy: f64, viewport: &[f64; 4]) -> u64 {
        planner.frame([dx, dy], viewport.map(|number| number as i32)).map_or(0, |frames| reply(&frames))
    }

    #[no_mangle]
    pub extern "C" fn plan_transform_frame(
        planner: &super::move_source::frame::Planner,
        boxes: &[[f64; 4]; 2],
    ) -> u64 {
        let [viewport, bounds] = boxes.map(|rect| rect.map(|v| v as i32));
        planner.transformed(viewport, bounds).map_or(0, |frames| reply(&frames))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_preview_request(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::preview_request::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_thumbnail_preview(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::thumbnail_preview::process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_editor_project(
        project: &mut super::editor_project::EditorProject,
        pointer: *const u8,
        length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&project.process(bytes))
    }

    /// # Safety
    /// The input is readable for length initialized bytes.
    #[no_mangle]
    pub unsafe extern "C" fn process_image_editor_selection(
        selection: &mut super::image_editor_selection::ImageEditorSelection,
        pointer: *const u8,
        length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&selection.process(bytes))
    }

    /// # Safety
    /// The input is readable for length initialized bytes.
    #[no_mangle]
    pub unsafe extern "C" fn process_shader_targets(
        state: &mut super::editor_targets::ShaderTargets,
        pointer: *const u8,
        length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&state.process(bytes))
    }

    /// # Safety
    /// The input is readable for length initialized bytes.
    #[no_mangle]
    pub unsafe extern "C" fn process_property_target(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::editor_targets::property(bytes))
    }

    /// # Safety
    /// The input is readable for length initialized bytes.
    #[no_mangle]
    pub unsafe extern "C" fn process_brush_binding(
        binding: &mut super::brush_binding::BrushBinding,
        pointer: *const u8,
        length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&binding.process(bytes))
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_stroke_queue(pointer: *const u8, length: usize, request_length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let (request, contents) = bytes.split_at(request_length);
        reply(&super::stroke_queue::process(request, contents))
    }

    #[no_mangle]
    pub unsafe extern "C" fn opacity_packet_header_end(pointer: *const u8, length: usize, packet_length: usize) -> usize {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::opacity_shader::header_end(bytes, packet_length).unwrap_or(0)
    }

    #[no_mangle]
    pub unsafe extern "C" fn prepare_image_opacity_packet(pointer: *const u8, length: usize, request_length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let (request, metadata) = bytes.split_at(request_length);
        match super::opacity_shader::prepare(request, metadata) {
            Ok(packet) => reply(&packet),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    #[no_mangle]
    pub extern "C" fn opacity_preview_size(width: f64, height: f64, ratio: f64, output: &mut [f64; 2]) {
        *output = super::opacity_shader::display_size([width, height], ratio);
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_render_lighting(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match render_lighting::process(bytes) {
            Ok(value) => reply(&serde_json::json!({"value": value})),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_render_camera(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match render_camera::process(bytes) {
            Ok(value) => reply(&serde_json::json!({"value": value})),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_render_appearance(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match render_appearance::process(bytes) {
            Ok(value) => reply(&serde_json::json!({"value": value})),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub extern "C" fn sequence_paint_size(edge: u32, slots: u32, memory_mib: u32, animated: bool) -> u32 {
        render_texture_atlas::sequence_paint_size(edge, slots, memory_mib, animated)
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_texture_pages(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::texture_page_budget::plan(bytes) {
            Ok(plan) => reply(&plan),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_render_textures(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match render_texture_atlas::process(bytes) {
            Ok(plan) => reply(&plan),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn specialize_trace_shader(pointer: *const u8, length: usize, mask: u32) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        std::str::from_utf8(bytes).ok()
            .and_then(|source| super::trace_shader::specialize(source, mask))
            .map_or(0, |shader| reply_bytes(shader.into_bytes()))
    }

    #[no_mangle]
    pub unsafe extern "C" fn render_texture_shader(pointer: *const u8, length: usize, layers: usize, sequence: bool) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match std::str::from_utf8(bytes).ok().and_then(|source| render_texture_atlas::sampling_shader(source, layers, sequence)) {
            Some(shader) => reply(&shader),
            None => reply(&serde_json::json!({"error": "当前渲染器无法配置贴图采样"})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn bind_model_steps(
        pointer: *const u8, length: usize, request_len: usize, model_len: usize
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let (request, payload) = bytes.split_at(request_len);
        let (model, topology) = payload.split_at(model_len);
        match model_binding::bind_steps(request, model, topology) {
            Ok(result) => reply_bytes(result),
            Err(error) => reply(&serde_json::json!({ "error": error })),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn validate_model_state(
        pointer: *const u8, length: usize, request_len: usize
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let (state, options) = bytes.split_at(request_len);
        if super::model_state::validate(state, options.first() == Some(&1)) {
            reply(&true)
        } else {
            reply(&serde_json::json!({"error": super::model_state::INVALID}))
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn model_history_fingerprint(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::model_state::fingerprint(bytes) {
            Ok(digest) => reply(&digest),
            Err(error) => reply(&serde_json::json!({ "error": error })),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_viewport_model_replay(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        reply(&super::registered_model_transform::viewport_replay(bytes)
            .unwrap_or_else(|| serde_json::json!({"error": "工程建模命令与模型绑定不一致"})))
    }

    #[no_mangle]
    pub unsafe extern "C" fn remap_geometry_masks(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::geometry_mask_links::remap(bytes) {
            Ok(result) => reply(&result),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn process_surface_bindings(
        pointer: *const u8, length: usize, request_len: usize, bindings_len: usize
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let (request, payload) = bytes.split_at(request_len);
        let (bindings, inputs) = payload.split_at(bindings_len);
        match super::surface_bindings::process(bindings, inputs, request) {
            Ok(plan) => reply(&plan),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn model_geometry_cache_key(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::geometry_cache::model_key(bytes) {
            Ok(key) => reply(&key),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_model_cache_file_checks(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::geometry_cache::file_checks(bytes) {
            Ok(plan) => reply(&plan),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn plan_viewport_state(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::geometry_cache::viewport_state(bytes) {
            Ok(value) => reply(&serde_json::json!({"value": value})),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub extern "C" fn open_viewport_read_cache() -> *mut super::geometry_cache::ViewportReadCache {
        Box::into_raw(Box::new(super::geometry_cache::ViewportReadCache::default()))
    }

    #[no_mangle]
    pub unsafe extern "C" fn viewport_read_cache_command(
        state: &mut super::geometry_cache::ViewportReadCache, pointer: *const u8, length: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match state.command(bytes) {
            Ok(value) => reply(&value),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn free_viewport_read_cache(
        state: *mut super::geometry_cache::ViewportReadCache,
    ) {
        drop(unsafe { Box::from_raw(state) });
    }

    #[no_mangle]
    pub unsafe extern "C" fn legacy_viewport_cache_keys(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::geometry_cache::viewport_keys(bytes) {
            Ok(keys) => reply(&keys),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn legacy_topology_tag(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match super::geometry_cache::topology_tag(bytes) {
            Ok(tag) => reply(&tag),
            Err(error) => reply(&serde_json::json!({ "error": error })),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn check_model_geometry_report(
        pointer: *const u8, length: usize, request_len: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let (expected, report) = bytes.split_at(request_len);
        match super::geometry_cache::check_report(report, expected) {
            Ok(()) => reply(&true),
            Err(error) => reply(&serde_json::json!({"error": error})),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn recover_model_steps(
        pointer: *const u8, length: usize, request_len: usize
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        let (binding, draft) = bytes.split_at(request_len);
        reply(&super::model_state::recover(binding, draft))
    }

    #[no_mangle]
    pub extern "C" fn obj_inspection_chunk_size() -> usize {
        obj_input::INPUT_CHUNK
    }

    #[no_mangle]
    pub extern "C" fn open_obj_inspection() -> *mut obj_input::ObjInspection {
        Box::into_raw(Box::new(obj_input::ObjInspection::default()))
    }

    #[no_mangle]
    pub unsafe extern "C" fn inspect_obj_chunk(
        state: *mut obj_input::ObjInspection, pointer: *const u8, length: usize, last: bool,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match unsafe { &mut *state }.push(bytes, last) {
            Ok(Some(materials)) => reply(&materials),
            Ok(None) => 0,
            Err(error) => reply(&serde_json::json!({ "error": error.to_string() })),
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn close_obj_inspection(state: *mut obj_input::ObjInspection) {
        drop(unsafe { Box::from_raw(state) });
    }

    fn profile_reply(result: Result<Vec<u8>, &'static str>) -> u64 {
        let mesh = result.unwrap_or_else(|error| {
            let mut bytes = vec![0; 4];
            bytes.extend_from_slice(error.as_bytes());
            bytes
        });
        reply_bytes(mesh)
    }

    #[no_mangle]
    pub extern "C" fn drawing_layer_limit() -> usize {
        crate::capacity::workbench_limit(7, 0)
    }

    /// # Safety
    /// Rows, triangle indices and brush parameters are disjoint, initialized f64 ranges.
    #[no_mangle]
    pub unsafe extern "C" fn character_dab(rows: *mut [f64; 7], count: usize,
        tris: *const [f64; 3], faces: usize, args: *const [f64; 13], tool: u32) {
        unsafe { super::character::dab(std::slice::from_raw_parts_mut(rows, count),
            std::slice::from_raw_parts(tris, faces), &*args, tool); }
    }

    /// # Safety
    /// Caller allocates count positions, n segments and four disjoint (id, weight) pairs per point.
    #[no_mangle]
    pub unsafe extern "C" fn character_sparse_weights(points: *const [f64; 3], count: usize,
        bones: *const [f64; 6], n: usize, out: *mut f64, radius: f64) {
        unsafe { super::character::weights(std::slice::from_raw_parts(points, count),
            std::slice::from_raw_parts(bones, n), std::slice::from_raw_parts_mut(out, count*8), radius); }
    }

    /// # Safety
    /// The topology and positions share the smoothing tool's packed layout.
    #[no_mangle]
    pub unsafe extern "C" fn model_deform_plan(
        topology: *const u32, count: usize, positions: *const [f64; 3], vertices: usize,
        kind: u32, world: *const [f64; 16],
    ) -> u64 {
        let (words, points) = unsafe {
            (std::slice::from_raw_parts(topology, count), std::slice::from_raw_parts(positions, vertices))
        };
        match super::model_smoothing::deform::plan(words, points, kind, unsafe { &*world }) {
            Ok(plan) => reply(&plan),
            Err(error) => reply(&serde_json::json!({ "error": error })),
        }
    }

    /// # Safety
    /// The mutable position plane is disjoint from the weights / destinations
    /// and the local, world, inverse-world and axis-angle frame.
    #[no_mangle]
    pub unsafe extern "C" fn model_deform_apply(
        positions: *mut [f64; 3], count: usize, extra: *const f64,
        transform: *const [f64; 55], radius: f64, kind: u32,
    ) {
        let points = unsafe { std::slice::from_raw_parts_mut(positions, count) };
        let extra = unsafe { std::slice::from_raw_parts(extra, if kind == 6 { count * 3 } else if kind >= 8 { count * 4 } else { count }) };
        super::model_smoothing::deform::apply(points, extra, unsafe { &*transform }, radius, kind);
    }

    /// # Safety
    /// The packed topology and positions are initialized, aligned input slices.
    #[no_mangle]
    pub unsafe extern "C" fn smooth_model_topology(
        topology: *const u32,
        topology_count: usize,
        positions: *const [f64; 3],
        vertex_count: usize,
        factor: f64,
        iterations: f64,
        axes: u32,
        keep_boundary: bool,
    ) -> u64 {
        let (topology, positions) = unsafe {
            (std::slice::from_raw_parts(topology, topology_count),
             std::slice::from_raw_parts(positions, vertex_count))
        };
        match super::model_smoothing::plan(topology, positions, factor, iterations, axes, keep_boundary) {
            Ok(step) => reply(&step),
            Err(error) => reply(&serde_json::json!({ "error": error })),
        }
    }

    #[no_mangle]
    pub extern "C" fn describe_model_transform(state: &super::model_transform::ModelTransform) -> u64 {
        reply(&state.describe())
    }

    #[no_mangle]
    pub extern "C" fn next_avc_level(width: u32, height: u32, fps: f64, after: u32) -> u32 {
        super::animation::mp4::next_avc_level(width, height, fps, after)
    }

    /// # Safety
    /// The caller supplies a readable JSON sample table, never the media payload.
    #[no_mangle]
    pub unsafe extern "C" fn animation_mp4(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        super::animation::mp4::header(bytes).map_or(0,reply_bytes)
    }

    /// # Safety
    /// Input must be a readable JSON slice in the shared WASM buffer.
    #[no_mangle]
    pub unsafe extern "C" fn plan_ui_gesture(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match crate::ui_gesture::plan(bytes) {
            Ok(frames) => reply(&frames),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    /// # Safety
    /// The caller provides a valid JSON buffer.
    #[no_mangle]
    pub unsafe extern "C" fn coat_layers(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match crate::coat_profile::plan(bytes) {
            Ok(stamps) => reply(&stamps),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    /// # Safety
    /// The caller provides a valid JSON buffer.
    #[no_mangle]
    pub unsafe extern "C" fn path_stamps(pointer: *const u8, length: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        match crate::path_brush::plan(bytes) {
            Ok(stamps) => reply(&stamps),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    /// # Safety
    /// RGBA storage contains width * height writable screen pixels.
    #[no_mangle]
    pub unsafe extern "C" fn udim_round_tip(
        pointer: *mut [u8; 4], width: usize, height: usize,
        x0: f64, y0: f64, x1: f64, y1: f64, radius: f64, hardness: u32, ink: u32,
    ) -> bool {
        if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) {
            return false;
        }
        let pixels = unsafe { std::slice::from_raw_parts_mut(pointer, width * height) };
        super::udim_tip::draw(pixels, width, [x0, y0], [x1, y1], radius, hardness, ink, None)
    }

    /// # Safety
    /// As for udim_round_tip, the buffer is writable RGBA for this rectangle.
    #[no_mangle]
    pub unsafe extern "C" fn udim_pen_tip(
        pointer: *mut [u8; 4], width: usize, height: usize,
        x0: f64, y0: f64, x1: f64, y1: f64, radius: f64, hardness: u32, ink: u32,
        axes: u32, start: f64, end: f64,
    ) -> bool {
        if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) {
            return false;
        }
        let Some(pen) = super::udim_tip::Pen::from_flags(axes, [start, end]) else { return false };
        let pixels = unsafe { std::slice::from_raw_parts_mut(pointer, width * height) };
        super::udim_tip::draw(pixels, width, [x0, y0], [x1, y1], radius, hardness, ink, Some(pen))
    }

    /// # Safety
    /// The input buffer contains a JSON header, packed triangles and a brush image.
    #[no_mangle]
    pub unsafe extern "C" fn project_udim_stroke(
        pointer: *const u8, length: usize, header: usize, triangles: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        if header > length || triangles > length - header {
            return reply(&serde_json::json!({"error":"三维笔触长度无效"}));
        }
        let (options, data) = bytes.split_at(header);
        let (faces, mask) = data.split_at(triangles);
        match crate::udim_stroke::project(options, faces, mask) {
            Ok(bytes) => reply_bytes(bytes),
            Err(error) => reply(&serde_json::json!({"error":error})),
        }
    }

    /// # Safety
    /// The caller owns a contiguous header, triangle stream and live PBR atlas.
    #[no_mangle]
    pub unsafe extern "C" fn surface_quality(
        pointer: *const u8, length: usize, header: usize, triangles: usize,
    ) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) };
        if header > length || triangles > length - header {
            return reply(&serde_json::json!({"error":"材质检查数据不完整"}));
        }
        let (options, data) = bytes.split_at(header);
        let (faces, pixels) = data.split_at(triangles);
        match crate::surface_quality::check(options, faces, pixels) {
            Ok(items) => reply(&items),
            Err(message) => reply(&serde_json::json!({"error":message})),
        }
    }

    fn reply(value: &impl serde::Serialize) -> u64 {
        reply_bytes(serde_json::to_vec(value).expect("kernel reply is JSON"))
    }

    fn reply_bytes(reply: Vec<u8>) -> u64 {
        let length = reply.len() as u64;
        let pointer = Box::into_raw(reply.into_boxed_slice()).cast::<u8>() as u32;
        (length << 32) | u64::from(pointer)
    }
}
