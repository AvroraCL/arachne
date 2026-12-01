//! Batched inverse mapping of the drawing workspace's bicubic grid.

const MAX_ITERATIONS: usize = 16;
const RESIDUAL: f64 = 1e-8;
type Cell = [[[f64; 2]; 4]; 4];

struct Grid<'a> {
    u: &'a [f64],
    v: &'a [f64],
    cells: &'a [Cell],
}

fn interval(knots: &[f64], value: f64, current: usize) -> usize {
    let last = knots.len() - 2;
    if (current == 0 || value >= knots[current])
        && (current == last || value < knots[current + 1])
    {
        current
    } else {
        knots.partition_point(|&knot| knot <= value).saturating_sub(1).min(last)
    }
}

impl Grid<'_> {
    // Inline the cell polynomial in both callers so the forward map can
    // omit derivatives and the inverse solver can keep them in registers.
    #[inline(always)]
    fn evaluate(&self, u: f64, v: f64, cached: &mut (usize,usize)) -> ([f64; 2], [f64; 2], [f64; 2]) {
        let i = interval(self.u, u, cached.0);
        let j = interval(self.v, v, cached.1);
        *cached = (i,j);
        let width = self.u[i + 1] - self.u[i];
        let height = self.v[j + 1] - self.v[j];
        let x = (u - self.u[i]) / width;
        let y = (v - self.v[j]) / height;
        let cell = &self.cells[j * (self.u.len() - 1) + i];
        let mut rows = [[0.0; 2]; 4];
        let mut slopes = [[0.0; 2]; 4];
        for (row, [a, b, c, d]) in cell.iter().enumerate() {
            for channel in 0..2 {
                rows[row][channel] = a[channel] + x * (b[channel] + x * (c[channel] + x * d[channel]));
                slopes[row][channel] = b[channel] + x * (2.0 * c[channel] + x * (3.0 * d[channel]));
            }
        }

        let mut point = [0.0; 2];
        let mut du = [0.0; 2];
        let mut dv = [0.0; 2];
        for channel in 0..2 {
            let [a,b,c,d] = rows.map(|row| row[channel]);
            let [e,f,g,h] = slopes.map(|row| row[channel]);
            point[channel] = a + y * (b + y * (c + y * d));
            du[channel] = (e + y * (f + y * (g + y * h))) / width;
            dv[channel] = (b + y * (2.0 * c + y * (3.0 * d))) / height;
        }
        (point, du, dv)
    }

    fn inverse(&self, target_x: f64, target_y: f64, cached: &mut (usize,usize)) -> (f64, f64, u8) {
        let mut u = target_x.clamp(0.0, 1.0);
        let mut v = target_y.clamp(0.0, 1.0);
        for _ in 0..MAX_ITERATIONS {
            let ([x, y], [du_x, du_y], [dv_x, dv_y]) = self.evaluate(u, v, cached);
            let ex = target_x - x;
            let ey = target_y - y;
            if ex.abs() < RESIDUAL && ey.abs() < RESIDUAL && ex.hypot(ey) < RESIDUAL {
                return (u, v, 1);
            }
            let determinant = du_x * dv_y - dv_x * du_y;
            if !(determinant > 1e-10) {
                break;
            }
            let step_u = (ex * dv_y - ey * dv_x) / determinant;
            let step_v = (du_x * ey - du_y * ex) / determinant;
            let limit = 1.0_f64.max(step_u.abs().max(step_v.abs()) / 0.125);
            u = (u + step_u / limit).clamp(-0.125, 1.125);
            v = (v + step_v / limit).clamp(-0.125, 1.125);
        }
        (u, v, 0)
    }
}

/// Solve one tile. The Python caller owns each contiguous buffer for the
/// duration of the call. Coordinates, knots and coefficients are read-only;
/// the three output buffers are independent, writable and non-overlapping.
///
/// # Safety
/// Each pointer is non-null, aligned and valid for its declared element count.
/// The coefficient buffer has (nv - 1) * (nu - 1) cells in row-major order.
/// Knot arrays have at least two entries and dimensions fit addressable memory.
#[no_mangle]
pub unsafe extern "C" fn arachne_inverse_smooth_grid_v1(
    u_knots: *const f64,
    nu: usize,
    v_knots: *const f64,
    nv: usize,
    coefficients: *const Cell,
    target_x: *const f64,
    target_y: *const f64,
    count: usize,
    output_u: *mut f64,
    output_v: *mut f64,
    valid: *mut u8,
) {
    use std::slice::{from_raw_parts, from_raw_parts_mut};

    if count == 0 {
        return;
    }
    let cells = (nv - 1) * (nu - 1);
    // The caller checks and retains NumPy storage before entering this ABI.
    let (grid, xs, ys, us, vs, flags) = unsafe {
        (
            Grid {
                u: from_raw_parts(u_knots, nu),
                v: from_raw_parts(v_knots, nv),
                cells: from_raw_parts(coefficients, cells),
            },
            from_raw_parts(target_x, count),
            from_raw_parts(target_y, count),
            from_raw_parts_mut(output_u, count),
            from_raw_parts_mut(output_v, count),
            from_raw_parts_mut(valid, count),
        )
    };
    let mut cached = (0,0);
    for index in 0..count {
        let (u, v, is_valid) = grid.inverse(xs[index], ys[index], &mut cached);
        us[index] = u;
        vs[index] = v;
        flags[index] = is_valid;
    }
}

mod adjustments;
mod adjustment_hue;
mod bicubic_resize;
mod asset_thumbnail;
pub use asset_thumbnail::asset_thumbnail;
mod brush;
mod brush_scatter;
mod live_frame;
mod live_inputs;
pub use live_inputs::serve_live_inputs;
mod preview_wire;
mod brush_tile_wire;
mod byte_box;
mod byte_mask;
mod color_pixels;
mod composite;
mod drawing_blend_mode;
mod source_planes;
mod edge;
mod feather_mask;
mod warp_setup;
mod filters;
mod stroke_blocks;
mod stroke_inflate;
pub mod file_hash;
mod file_stamp;
mod blender_api;
mod blender_camera;
mod blender_capture;
mod blender_cycles;
mod blender_material;
mod blender_migration;
mod blender_render_passes;
mod blender_render_frame;
mod blender_uv_fingerprint;
mod blender_viewport_export;
mod blender_viewport_frame;
mod blender_viewport_session;
mod blender_viewport_worker;
mod blender_render_lighting;
mod blender_render_optics;
mod blender_render_settings;
mod blender_render_visibility;
mod blender_scene_bounds;
mod blender_model;
mod blender_model_scene;
mod legacy_blender_surface;
mod camera_framing;
mod render_camera_math;
mod cycles_lighting;
mod blender_shader_graph;
mod blender_json;
pub use blender_json::equal_value as equal_json_values;
mod cycles_capture;
mod cycles_session_wire;
mod cycles_viewport_plan;
mod cycles_visibility;
mod cycles_worker_window;
mod render_lighting;
mod render_region;
#[cfg(test)]
mod render_readback;
mod render_png;
pub use render_png::{png_size_matches, write_render_png};
mod png_header;
mod path_trace_artifacts;
mod path_trace_delivery;
mod path_trace_input;
mod registered_asset_files;
mod render_material_plan;
pub use path_trace_input::prepare_path_trace_input;
pub use path_trace_delivery::process as process_path_trace_delivery;
pub use path_trace_artifacts::pack_path_trace_artifacts;
mod render_exr;
mod render_exr_spaces;
pub use render_exr::check_render_exr;
mod cycles_outputs;
mod cycles_devices;
pub use cycles_devices::{cycles_device_report, CyclesDeviceProbe};
mod cycles_passes;
mod cycles_policy;
mod cycles_light_paths;
mod cycles_render_report;
pub use cycles_render_report::LegacyCyclesFrame;
pub use cycles_session_wire::relay_cycles_session_events;
mod render_appearance_report;
pub use cycles_outputs::verify_cycles_outputs;
mod document_png;
mod framed_document;
pub use document_png::extract_mesh_mask;
mod document_stack;
mod document_raster;
mod drawing_scratch;
mod opacity_planes;
mod document_exr;
mod document_export;
mod curve_geometry;
mod curve_histogram;
mod document_preview;
mod document_dimensions;
mod exr_scanlines;
mod image_gradient;
mod layer_styles;
mod mask;
mod mask_replay;
mod material_mix;
mod material_noise;
mod material_ramp;
mod material_math;
mod material_wave;
mod material_surface;
mod material_atlas;
mod process_lock;
pub use process_lock::open_process_lock;
mod material_mesh;
mod material_mask;
mod material_mask_stack;
mod material_stack;
mod material_images;
mod material_bake_output;
pub use material_bake_output::baked_material_files;
mod material_bake_job;
pub use material_bake_job::{bake_material_fills, bake_material_fills_input, run_material_previews, write_material_preview};
mod material_eval;
pub mod asset_png;
pub mod texture_archive_plan;
pub mod texture_presets;
pub use material_images::{normalize_material_images, prepare_material_maps};
mod material_raster;
mod material_cache;
pub use material_raster::{prepare_blender_graph_profiles, stage_material_profiles};
mod icc_upload;
pub use icc_upload::prepare_profile_upload;
mod installed_profiles;
pub use installed_profiles::{list_installed_profiles, read_installed_profile};
mod document_photo;
mod document_proof;
pub use document_photo::{normalize_document_photo, prepare_document_photo};
mod tiff_chunks;
mod tiff_old_jpeg;
mod tiff_legacy_gray;
mod tiff_color;
mod tiff_palette;
mod tiff_photo;
mod tiff_word_fax;
mod tiff_ycbcr;
mod icc;
mod icc_pixels;
mod mesh_ids;
mod mesh_bake;
mod mesh_map_request;
pub use mesh_bake::{bake_mesh_maps, bake_mesh_normal, prepare_mesh_operation};
mod mesh_pick;
mod fill_projection;
mod fill_tile;
mod fill_frames;
mod font_metadata;
pub use font_metadata::write_font_metadata;
mod text_effects;
mod text_bounds;
mod text_flow;
mod text_glyphs;
mod text_asset;
pub use text_asset::{prepare_text_asset, write_text_asset};
mod glb_binary;
mod glb_header;
mod glb_writer;
mod gltf_embed;
mod gltf_input;
pub use gltf_embed::embed_gltf;
mod demo_glb;
mod demo_project;
mod legacy_viewport_key;
mod release_demo;
mod legacy_demo;
pub use legacy_demo::{seed_legacy_demo, LegacyDemoStep};
mod blender_demo_scene;
pub use release_demo::{install_release_demo, stage_release_demo};
#[path = "transaction-wasm/src/workspace_paths.rs"]
mod workspace_paths;
pub use workspace_paths::install_root_aliases;
pub use demo_project::native_demo_template;
pub use demo_glb::write_demo_glb;
mod primitive_glb;
pub use primitive_glb::write_primitive_glb;
mod glb_image;
mod glb_description;
pub use glb_description::{write_glb_description, write_glb_project};
mod model_import;
mod model_source_install;
pub use model_source_install::{install_checked_glb_registration, install_glb_registration, register_primitive};
pub use model_import::prepare_model_import;
#[path = "uv-selection-wasm/src/model_binding.rs"]
mod model_binding;
#[allow(dead_code)]
#[path = "uv-selection-wasm/src/model_state.rs"]
mod model_state;
pub fn validated_model_history_fingerprint(bytes: &[u8]) -> Result<Option<String>, &'static str> {
    if !model_state::validate(bytes, false) {
        return Err(model_state::INVALID);
    }
    model_state::fingerprint(bytes)
}
#[path = "uv-selection-wasm/src/vector_geometry.rs"]
mod vector_geometry;
#[path = "uv-selection-wasm/src/source_materials.rs"]
mod source_materials;
pub use source_materials::{check_records as check_source_materials, Registered as RegisteredSourceMaterials};
mod model_update;
pub use model_update::prepare_glb_update;
mod model_file_binding;
mod legacy_history;
pub use model_file_binding::{
    read_registered_material_slots,
    write_bound_model, write_legacy_migration_history, write_model_metadata, write_registered_viewport, write_render_scene_info,
    write_viewport_manifest_files,
};
mod render_scene_info;
#[path = "uv-selection-wasm/src/render_visibility.rs"]
mod render_visibility;
mod glb_history;
mod registration_files;
mod registered_viewport;
mod glb_registration;
pub use glb_registration::register_glb;
mod legacy_glb;
mod legacy_atlas;
mod legacy_gltf;
mod legacy_guides;
mod legacy_scene;
mod legacy_viewport_scene;
mod legacy_topology;
mod legacy_uv_audit;
mod legacy_visibility;
mod legacy_surface_capture;
mod legacy_viewport;
mod legacy_viewport_job;
pub use legacy_glb::{copy_migrated_assets, install_legacy_glb, LegacyMigration};
pub use legacy_atlas::build_legacy_atlases;
pub use legacy_guides::build_legacy_guides;
pub use legacy_topology::restore_legacy_topology;
pub use legacy_scene::LegacyScene;
pub use legacy_viewport_job::LegacyViewportJob;
pub use legacy_viewport::finish_legacy_viewport;
mod glb_surface_cache;
pub use glb_surface_cache::rebuild_glb_surface;
mod glb_texture_maps;
pub use glb_texture_maps::{extract_glb_texture_maps, seed_glb_slot_maps};
mod glb_mesh_export;
mod paint_glb_export;
pub use paint_glb_export::{export_baked_glb, export_model_glb, export_paint_glb};
mod glb_scene;
mod glb_topology;
mod registered_glb;
mod release_icon;
pub use release_icon::write_release_ico;
pub use registered_glb::registered_uv_matches;
pub use glb_topology::write_registered_topology;
mod uv_gutter;
mod uv_guide;
pub use uv_guide::{serve_uv_picks, write_uv_guide};
mod mesh_vectors;
mod model_matrix;
mod model_transform;
mod morphology;
mod obj_import;
mod obj_input;
mod obj_material;
pub use obj_import::import_obj;
mod paint_batch;
mod paint_channel;
mod paint_replay;
mod paint_sample;
mod path_selection;
mod pixel_index;
mod projector;
mod registration_atlas;
mod registration_cache;
mod registration_guides;
mod registration_surface;
mod projection_scope;
mod registration_topology;
mod normal_projection;
mod sampling;
mod selection;
mod selection_masks;
mod selection_request;
mod local_edge;
mod pen_geometry;
mod pen_path;
pub use selection_request::{prepare_selection_asset, write_selection_preview, write_selection_reply};
pub use document_export::write_document_export;
pub use document_preview::{prepare_document_asset, prepare_document_selection, run_document_previews, write_document_preview};
mod shapes;
mod source_material_mark;
pub use source_material_mark::{prepare_source_material_mark, project_source_material_mark};
mod transfer;
mod tga_image;
mod uv_selection;
