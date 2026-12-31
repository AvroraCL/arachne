//! Mix the PBR material stack in its interleaved working channels.

use crate::color_pixels::{unit_byte, SRGB_QUANTIZATION};
use crate::composite::{select_channel_blend, NORMAL};
use crate::material_ramp::GraphSamples;
use crate::material_levels::Levels;
use crate::sampling::DocumentSamples;
use crate::transfer::linear_luminance64;
use std::ffi::c_void;
use std::mem::{size_of, MaybeUninit};
use std::slice::{from_raw_parts, from_raw_parts_mut};

const WIDTH: usize = 14;
const NORMAL_COMBINE: u8 = 20;

pub(crate) type WorkingPixel = [f32; WIDTH];

pub(crate) enum FillSamples<'a, const C: usize> {
    Narrow(&'a [[f32; C]]),
    Wide(&'a [[f64; C]]),
    Graph(&'a [WorkingPixel]),
}

fn blend_mode(name: &str) -> Result<u8, &'static str> {
    Ok(match name {
        "normal" => NORMAL, "multiply" => 1, "screen" => 2, "overlay" => 3,
        "darken" => 6, "lighten" => 7, "add" => 10, "difference" => 12,
        "subtract" => 14, "normalCombine" => NORMAL_COMBINE,
        _ => return Err("材质混合模式无效"),
    })
}

#[derive(Clone)]
pub(crate) struct FillBlend {
    pub levels: Vec<(Levels, f64)>,
    pub column: usize,
    pub opacity: f64,
    pub rotation: Option<[f64; 2]>,
    mode: u8,
}

impl FillBlend {
    pub(crate) fn new(column: usize, opacity: f64, mode: &str, rotation: Option<[f64; 2]>) -> Result<Self, &'static str> {
        Ok(Self { column, opacity, rotation, mode: blend_mode(mode)?, levels: Vec::new() })
    }

    pub(crate) fn apply<const C: usize>(
        &self, target: &mut [WorkingPixel], ids: &[isize], weights: &[f64],
        ink: FillSamples<'_, C>, scalar: Option<f64>,
    ) {
        self.apply_samples(target, ids, weights, ink, scalar, None, None);
    }

    pub(crate) fn apply_document<const C: usize>(
        &self, target: &mut [WorkingPixel], ids: &[isize], weights: &[f64],
        ink: &DocumentSamples<C>,
    ) {
        self.apply_samples(target, ids, weights, FillSamples::Narrow(&ink.values), None, Some(&ink.alpha), None);
    }

    pub(crate) fn apply_overlay<const C: usize>(
        &self, target: &mut [WorkingPixel], ids: &[isize], weights: &[f64],
        ink: FillSamples<'_, C>, overlay: &DocumentSamples<C>,
    ) {
        self.apply_samples(target, ids, weights, ink, None, None, Some(overlay));
    }

    fn apply_samples<const C: usize>(
        &self, target: &mut [WorkingPixel], ids: &[isize], weights: &[f64],
        ink: FillSamples<'_, C>, scalar: Option<f64>, alpha: Option<&[f32]>,
        overlay: Option<&DocumentSamples<C>>,
    ) {
        assert!(matches!(C, 1|3) && self.column + C <= WIDTH && (self.mode != NORMAL_COMBINE || C == 3));
        // A normal fill without channel transforms needs only the adjusted
        // source. Keep the typed rows instead of building strided descriptors.
        if self.mode == NORMAL && self.rotation.is_none()
            && alpha.is_none() && overlay.is_none()
        {
            let narrow = |pixel| apply_levels(pixel, &self.levels, |v| v as f32).map(f64::from);
            let wide = |pixel| apply_levels(pixel, &self.levels, |v| v);
            let sample = match ink {
                FillSamples::Narrow([pixel]) => narrow(*pixel),
                FillSamples::Wide([pixel]) => wide(*pixel),
                FillSamples::Narrow(rows) => {
                    assert_eq!(rows.len(), ids.len());
                    return self.mix_rows(target, ids, weights, |i| narrow(rows[i]));
                }
                FillSamples::Wide(rows) => {
                    assert_eq!(rows.len(), ids.len());
                    return self.mix_rows(target, ids, weights, |i| wide(rows[i]));
                }
                FillSamples::Graph(rows) => {
                    assert_eq!(rows.len(), ids.len());
                    return self.mix_rows(target, ids, weights, |i| {
                        narrow(std::array::from_fn(|c| rows[i][self.column + c]))
                    });
                }
            };
            // Constant fills have no per-pixel source reads to skip.
            for (&id, &coverage) in ids.iter().zip(weights) {
                if coverage == 0.0 {
                    continue;
                }
                let weight = coverage * self.opacity;
                let backdrop = &mut target[id as usize][self.column..self.column + C];
                mix(backdrop, sample, weight);
            }
            return;
        }
        let descriptor = |samples, width, len, kind| {
            assert!(len == 1 || len == ids.len());
            GraphSamples { samples, row_stride: if len == 1 { 0 } else { C as isize * width }, channel_stride: width, kind }
        };
        let ink = match ink {
            FillSamples::Narrow(rows) => descriptor(rows.as_ptr().cast(), 4, rows.len(), 0),
            FillSamples::Wide(rows) => descriptor(rows.as_ptr().cast(), 8, rows.len(), 1),
            FillSamples::Graph(rows) => {
                assert_eq!(rows.len(), ids.len());
                GraphSamples {samples: rows.as_ptr().cast::<f32>().wrapping_add(self.column).cast(),
                    row_stride: (WIDTH * size_of::<f32>()) as isize, channel_stride: size_of::<f32>() as isize, kind: 0}
            }
        };
        let empty = GraphSamples { samples: std::ptr::null(), row_stride: 0, channel_stride: 0, kind: 0 };
        let alpha_samples = |rows: &[f32]| {
            assert_eq!(rows.len(), ids.len());
            GraphSamples { samples: rows.as_ptr().cast(), row_stride: 4, channel_stride: 4, kind: 0 }
        };
        let [cos, sin] = self.rotation.unwrap_or([1.0, 0.0]);
        let layer = MaterialLayer { mask: empty, decal_alpha: empty, opacity: 1.0, cos, sin, mark_coverage: false, strokes: false, input_only: false };
        let channel = MaterialChannel {
            ink, alpha: alpha.map_or(empty, alpha_samples),
            overlay: overlay.map_or(empty, |rows| descriptor(rows.values.as_ptr().cast(), 4, rows.values.len(), 0)),
            overlay_alpha: overlay.map_or(empty, |rows| alpha_samples(&rows.alpha)),
            column: self.column, components: C,
            opacity: self.opacity, mode: self.mode, normalize_ink: false, rotate: self.rotation.is_some(),
            weak_overlay: self.levels.is_empty() && scalar.is_some() && self.mode == 3, complement: scalar.map_or(0.0, |value| (1.0 - value) as f32),
        };
        let anchors = AnchorTiles { coverage: std::ptr::null_mut(), luminance: std::ptr::null_mut() };
        if ink.kind == 0 {
            write_channel::<C, false>(target, &mut [], ids, weights, 0, &layer, &channel, &anchors, &self.levels);
        } else {
            write_channel::<C, true>(target, &mut [], ids, weights, 0, &layer, &channel, &anchors, &self.levels);
        }
    }

    fn mix_rows<const C: usize>(
        &self, target: &mut [WorkingPixel], ids: &[isize], weights: &[f64],
        sample: impl Fn(usize) -> [f64; C],
    ) {
        // Masks often leave long empty spans inside a partially covered tile.
        // Inspect their weights before loading IDs or any material channels.
        // A fixed-size reduction lets the compiler test adjacent weights
        // together, while still treating both signs of zero as uncovered.
        const BLOCK: usize = 16;
        let count = weights.len().min(ids.len());
        for (block, chunk) in weights[..count].chunks(BLOCK).enumerate() {
            if chunk.iter().fold(true, |blank, &w| blank & (w == 0.0)) {
                continue;
            }
            for (offset, &coverage) in chunk.iter().enumerate() {
                if coverage != 0.0 {
                    let i = block * BLOCK + offset;
                    let backdrop = &mut target[ids[i] as usize][self.column..self.column + C];
                    mix(backdrop, sample(i), coverage * self.opacity);
                }
            }
        }
    }

    pub(crate) fn isolated(&self) -> Self {
        Self { mode: NORMAL, ..self.clone() }
    }

    pub(crate) fn plain_scalar(&self) -> bool {
        self.mode == NORMAL
    }

    pub(crate) fn apply_stroke<const C: usize>(
        &self, target: &mut [WorkingPixel], written: &mut [u8], ids: &[isize], weights: &[f64],
        alpha: &[f32], values: &[f32], anchors: &mut PaintAnchors, input_only: bool,
    ) {
        assert_eq!(alpha.len(), ids.len());
        assert_eq!(values.len(), C * ids.len());
        // Plain RGB strokes already have typed, premultiplied rows. Read them
        // directly when there is no anchor to publish. Keep normalization and
        // per-level rounding in f32 before the final f64 blend.
        if C == 3 && self.mode == NORMAL && !input_only
            && anchors.coverage.is_none() && anchors.luminance.is_none()
        {
            let rows = values.as_chunks::<C>().0;
            for (i, (&id, &coverage)) in ids.iter().zip(weights).enumerate() {
                let alpha = alpha[i];
                let ink = if alpha > 0. { rows[i].map(|v| v / alpha) } else { [0.; C] };
                let ink = apply_levels(ink, &self.levels, |v| v as f32);
                let weight = coverage * self.opacity * f64::from(alpha);
                if weight > 0. { written[id as usize] = 1; }
                let backdrop = &mut target[id as usize][self.column..self.column + C];
                mix(backdrop, ink.map(f64::from), weight);
            }
            return;
        }
        let samples = |values: &[f32], stride: usize| GraphSamples {
            samples: values.as_ptr().cast(), row_stride: stride as isize * 4, channel_stride: 4, kind: 0,
        };
        let empty = GraphSamples { samples: std::ptr::null(), row_stride: 0, channel_stride: 0, kind: 0 };
        let layer = MaterialLayer { mask: empty, decal_alpha: empty, opacity: 1.0, cos: 1.0, sin: 0.0,
            mark_coverage: false, strokes: true, input_only };
        let channel = MaterialChannel {
            ink: samples(values, C), alpha: samples(alpha, 1), overlay: empty, overlay_alpha: empty,
            column: self.column, components: C, opacity: self.opacity, mode: self.mode,
            normalize_ink: true, rotate: false, weak_overlay: false, complement: 0.0,
        };
        let tiles = AnchorTiles {
            coverage: anchors.coverage.as_mut().map_or(std::ptr::null_mut(), Vec::as_mut_ptr),
            luminance: anchors.luminance.as_mut().map_or(std::ptr::null_mut(), Vec::as_mut_ptr),
        };
        write_channel::<C, false>(target, written, ids, weights, 0, &layer, &channel, &tiles, &self.levels);
    }
}

#[derive(Default)]
pub(crate) struct PaintAnchors {
    pub(crate) extra: [Option<Vec<f32>>; 6],
    pub(crate) coverage: Option<Vec<f32>>,
    pub(crate) luminance: Option<Vec<f32>>,
}

pub(crate) fn pack_bake_pixels(input: &[WorkingPixel], output: &mut [[u8; WIDTH]], normalize: bool) {
    pack_material_pixels(input, output, normalize);
}

pub(crate) fn pack_material_pixels<const STRIDE: usize>(
    input: &[WorkingPixel], output: &mut [[u8; STRIDE]], normalize: bool,
) {
    assert_eq!(input.len(), output.len());
    // These typed slices establish the packer's extent and disjointness.
    unsafe { arachne_pack_material_v3(input.as_ptr(), output.as_mut_ptr().cast(), input.len(), STRIDE, normalize) };
}

// Use the same order as the material worker's three-component reduction.
macro_rules! normals {
    ($combined:ident,$rgb:ident,$ty:ty) => {
        fn $rgb([x,y,z]: [$ty; 3]) -> [f64; 3] {
            let length = ((x*x + y*y) + z*z).sqrt();
            let unit = if length > 1e-8 { [x/length,y/length,z/length] } else { [0.0,0.0,1.0] };
            unit.map(|c| f64::from(c) * 0.5 + 0.5)
        }

        fn $combined(base: [f32; 3], detail: [$ty; 3]) -> [f64; 3] {
            let [x,y,z] = base.map(|v| v * 2.0 - 1.0);
            let [r,g,b] = detail.map(|v| v * 2.0 - 1.0);
            let base_xy = [x,y].map(|v| if v.abs() <= 1.0/255.0 + 1e-6 { 0.0 } else { v });
            let detail_xy = [r,g].map(|v| if v.abs() <= 1.0/255.0 + 1e-6 { 0.0 } else { v });
            $rgb([<$ty>::from(base_xy[0]) + detail_xy[0], <$ty>::from(base_xy[1]) + detail_xy[1],
                 <$ty>::from(z) * b])
        }
    };
}
normals!(combine_normal32, normal32, f32);
normals!(combine_normal64, normal64, f64);

fn finish_group<A: Copy>(
    pixels: &mut [[f32; WIDTH]], backdrop: &[[f32; WIDTH]], coverage: &[A],
    child: &mut [bool], parent: &mut [bool], generated: bool,
    resolve: impl Fn(&mut [f32; WIDTH], &[f32; WIDTH], A) -> bool,
) {
    for ((pixel, back), (&coverage, (child, parent))) in pixels.iter_mut().zip(backdrop)
        .zip(coverage.iter().zip(child.iter_mut().zip(parent)))
    {
        if generated {
            *child |= pixel != back;
        }
        let visible = resolve(pixel, back, coverage);
        *parent |= *child && visible;
    }
}

#[repr(C)]
pub struct GroupMask {
    values: *const c_void,
    opacity: f64,
    wide: bool,
    generated: bool,
}

impl GroupMask {
    unsafe fn apply(
        &self,
        pixels: &mut [[f32; WIDTH]],
        backdrop: &[[f32; WIDTH]],
        child: &mut [bool],
        parent: &mut [bool],
    ) {
        macro_rules! apply {
            ($kind:ty) => {{
                let coverage = unsafe { from_raw_parts(self.values.cast::<$kind>(), pixels.len()) };
                let opacity = self.opacity as $kind;
                finish_group(pixels, backdrop, coverage, child, parent, self.generated,
                    |pixel, backdrop, coverage| {
                        let amount = opacity * coverage;
                        for (channel, &back) in pixel.iter_mut().zip(backdrop) {
                            // Subtract before promoting to the mask's precision.
                            let delta = (*channel - back) as $kind;
                            *channel = (back as $kind + delta * amount) as f32;
                        }
                        amount > 0.0
                    });
            }};
        }
        if self.wide { apply!(f64) } else { apply!(f32) }
    }
}

#[derive(Default)]
struct Group {
    layer: usize,
    backdrop: Vec<[f32; WIDTH]>,
    written: Vec<bool>,
}

#[derive(Default)]
pub struct MaterialGroups {
    depth: usize,
    groups: Vec<Group>,
}

#[no_mangle]
pub extern "C" fn arachne_create_material_groups_v1() -> *mut MaterialGroups {
    Box::into_raw(Box::new(MaterialGroups::default()))
}

/// # Safety
/// Only free a live handle returned by arachne_create_material_groups_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_material_groups_v1(groups: *mut MaterialGroups) {
    drop(unsafe { Box::from_raw(groups) });
}

/// Initialize the next 14-channel material tile.
/// # Safety
/// The output contains count writable pixels, disjoint from base.
#[no_mangle]
pub unsafe extern "C" fn arachne_seed_material_tile_v1(
    pixels: *mut MaybeUninit<[f32; WIDTH]>, count: usize, base: &[f32; WIDTH],
) {
    unsafe { from_raw_parts_mut(pixels, count) }.fill(MaybeUninit::new(*base));
}

type ReadGroupMask = unsafe extern "C" fn(usize, &mut GroupMask) -> bool;

/// Close finished groups from the inside out, then open the incoming groups.
/// The callback supplies each mask at close time, after the child anchors exist.
/// The returned flags belong to the innermost group, or the root when ungrouped.
/// # Safety
/// Pixels and root_written are disjoint, initialized arrays with count entries.
/// Target contains outer-to-inner group IDs. A successful callback provides an
/// aligned, initialized coverage array of count entries, valid until the next
/// callback. The written flags may be used until the next group transition.
/// Do not reenter the same workspace from its callback.
#[no_mangle]
pub unsafe extern "C" fn arachne_transition_material_groups_v1(
    workspace: &mut MaterialGroups,
    target: *const usize,
    target_depth: usize,
    pixels: *mut [f32; WIDTH],
    root_written: *mut bool,
    count: usize,
    read_mask: ReadGroupMask,
) -> *mut bool {
    let (target, pixels, root) = unsafe {
        (from_raw_parts(target, target_depth), from_raw_parts_mut(pixels, count),
         from_raw_parts_mut(root_written, count))
    };
    let shared = workspace.groups[..workspace.depth].iter().zip(target)
        .take_while(|(group, &layer)| group.layer == layer)
        .count();
    while workspace.depth > shared {
        workspace.depth -= 1;
        let (parents, rest) = workspace.groups.split_at_mut(workspace.depth);
        let group = &mut rest[0];
        let parent = parents.last_mut().map_or(&mut *root, |parent| parent.written.as_mut_slice());
        let mut mask = GroupMask { values: std::ptr::null(), opacity: 0.0, wide: false, generated: false };
        if !unsafe { read_mask(group.layer, &mut mask) } {
            return std::ptr::null_mut();
        }
        unsafe { mask.apply(pixels, &group.backdrop, &mut group.written, parent) };
    }
    for &layer in &target[shared..] {
        if workspace.depth == workspace.groups.len() {
            workspace.groups.push(Group::default());
        }
        let group = &mut workspace.groups[workspace.depth];
        group.layer = layer;
        group.backdrop.clear();
        group.backdrop.extend_from_slice(pixels);
        group.written.clear();
        group.written.resize(count, false);
        workspace.depth += 1;
    }
    if workspace.depth == 0 {
        root.as_mut_ptr()
    } else {
        workspace.groups[workspace.depth - 1].written.as_mut_ptr()
    }
}

fn pack_block<const NORMALIZE_NORMALS: bool, const STRIDE: usize, const SAME_MAPS: bool>(
    source: &[[f32; WIDTH]],
    output: &mut [MaybeUninit<[u8; STRIDE]>],
) {
    let linear = unit_byte;
    let table = &*SRGB_QUANTIZATION;
    let srgb = |c| table.byte(c);
    let mut pixel = [0; STRIDE];
    let mut first = true;
    for (&[r, g, b, metallic, roughness, nx, ny, nz, height, er, eg, eb, alpha, ao], destination)
        in source.iter().zip(output)
    {
        pixel[..5].copy_from_slice(&[srgb(r), srgb(g), srgb(b), linear(metallic), linear(roughness)]);
        if STRIDE != 6 && (!SAME_MAPS || first) {
            first = false;
            let normal = [nx, ny, nz];
            let [nx, ny, nz] = if NORMALIZE_NORMALS {
                normal32(normal.map(|c| c * 2.0 - 1.0)).map(|c| c as f32)
            } else {
                normal
            };
            let start = STRIDE - 9;
            pixel[start..].copy_from_slice(&[
                linear(nx), linear(ny), linear(nz), linear(height),
                srgb(er), srgb(eg), srgb(eb), linear(alpha), linear(ao),
            ]);
        }
        destination.write(pixel);
    }
}

fn pack_shared_maps<const STRIDE: usize>(
    source: &[WorkingPixel],
    output: &mut [MaybeUninit<[u8; STRIDE]>],
) {
    // A tile with an authored normal map usually varies from its first
    // few pixels. Keep that case on the regular contiguous packing loop.
    let tail = |p: &WorkingPixel| std::array::from_fn::<_, 9, _>(|i| p[5 + i].to_bits());
    if source.len() < 64 || tail(&source[0]) != tail(&source[1]) {
        pack_block::<true, STRIDE, false>(source, output);
        return;
    }
    for (rows, out) in source.chunks(64).zip(output.chunks_mut(64)) {
        let first = tail(&rows[0]);
        if !rows[1..].iter().all(|p| tail(p) == first) {
            pack_block::<true, STRIDE, false>(rows, out);
            continue;
        }
        let head = |p: &WorkingPixel| std::array::from_fn::<_, 5, _>(|i| p[i].to_bits());
        let color = head(&rows[0]);
        if rows[1..].iter().all(|p| head(p) == color) {
            let mut pixel = [MaybeUninit::uninit()];
            pack_block::<true, STRIDE, false>(&rows[..1], &mut pixel);
            out.fill(pixel[0]);
        } else {
            pack_block::<true, STRIDE, true>(rows, out);
        }
    }
}

/// Pack all PBR channels directly into the preview or bake byte buffer.
/// The graph's paint inputs retain the tangent components as authored.
/// # Safety
/// Input has count 14-component pixels. Output has count pixels of stride
/// 6, 14, or 15, and does not overlap the input.
#[no_mangle]
pub unsafe extern "C" fn arachne_pack_material_v3(
    input: *const [f32; WIDTH],
    output: *mut u8,
    count: usize,
    stride: usize,
    normalize_normals: bool,
) {
    let input = unsafe { from_raw_parts(input, count) };
    unsafe fn write<const NORMALIZE: bool, const STRIDE: usize>(input: &[[f32; WIDTH]], output: *mut u8) {
        let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<[u8; STRIDE]>>(), input.len()) };
        if NORMALIZE && STRIDE != 6 {
            pack_shared_maps::<STRIDE>(input, output);
        } else {
            pack_block::<NORMALIZE, STRIDE, false>(input, output);
        }
    }
    unsafe {
        match (stride, normalize_normals) {
            (6, _) => write::<false, 6>(input, output),
            (14, false) => write::<false, 14>(input, output),
            (14, true) => write::<true, 14>(input, output),
            (15, false) => write::<false, 15>(input, output),
            (15, true) => write::<true, 15>(input, output),
            _ => unreachable!(),
        }
    }
}

pub(crate) fn finish_live<const STRIDE: usize>(
    pixels: &mut [[u8; STRIDE]], width: usize, height: usize,
    protected: &[u8], conflict: &[u8], written: &[u8], eligible: Option<&[u8]>,
) {
    let flags = |row: &mut [[u8; STRIDE]], y: usize| {
        let span = y * width..(y + 1) * width;
        let protected = &protected[span.clone()];
        let conflict = &conflict[span.clone()];
        let written = &written[span.clone()];
        // Higher status codes take precedence. Compare each mask to zero
        // before taking the maximum: a mask may use any nonzero byte.
        let status = |i: usize| {
            u8::from(protected[i] != 0)
                .max(2 * u8::from(conflict[i] != 0))
                .max(3 * u8::from(written[i] != 0))
        };
        if let Some(eligible) = eligible {
            let guide = &eligible[span];
            for i in 0..width {
                row[i][5] = status(i) | (u8::from(guide[i] != 0) << 2);
            }
        } else {
            for i in 0..width {
                row[i][5] = status(i);
            }
        }
    };
    // Gutter padding propagates PBR texels, while diagnostics always refer to
    // their original atlas cells. Fill them here and flip the rows for HTTP.
    let half = height / 2;
    let (lower, upper) = pixels.split_at_mut(half * width);
    let (center, upper) = upper.split_at_mut((height % 2) * width);
    if !center.is_empty() { flags(center, half); }
    let flip = |start: usize, lower: &mut [[u8; STRIDE]], upper: &mut [[u8; STRIDE]]| {
        for (row, (a, b)) in lower.chunks_exact_mut(width).zip(upper.rchunks_exact_mut(width)).enumerate() {
            let y = start + row;
            flags(a, y);
            flags(b, height - y - 1);
            a.swap_with_slice(b);
        }
    };
    // Pair opposite ends before splitting the work. The partial last strip
    // is next to the center on both sides, even for odd heights.
    const MIN_PAIRS: usize = crate::mask::DOCUMENT_TILE_PIXELS;
    if lower.len() < 2 * MIN_PAIRS {
        flip(0, lower, upper);
        return;
    }
    let rows = MIN_PAIRS.div_ceil(width);
    let mut strips: Vec<_> = lower.chunks_mut(rows * width)
        .zip(upper.rchunks_mut(rows * width)).collect();
    crate::pixel_bands::for_each_band(&mut strips, 1, |first, band| {
        for (i, (a, b)) in band.iter_mut().enumerate() {
            flip((first + i) * rows, a, b);
        }
    });
}

#[test]
fn live_status_preserves_priority_and_orientation_for_both_layouts() {
    fn check<const STRIDE: usize>(width: usize, height: usize) {
        let count = width * height;
        let mask = |bit| (0..count).map(|i| if i & bit != 0 { 255 } else { 0 }).collect::<Vec<u8>>();
        let (protected, conflict, written, guide) = (mask(1), mask(2), mask(4), mask(8));
        for eligible in [None, Some(guide.as_slice())] {
            let mut pixels: Vec<_> = (0..count).map(|i| [i as u8; STRIDE]).collect();
            finish_live(&mut pixels, width, height, &protected, &conflict, &written, eligible);
            for (i, pixel) in pixels.iter().enumerate() {
                let src = (height - 1 - i / width) * width + i % width;
                let mut expected = [src as u8; STRIDE];
                expected[5] = if written[src] != 0 { 3 } else if conflict[src] != 0 { 2 }
                    else { u8::from(protected[src] != 0) };
                if eligible.is_some() && guide[src] != 0 {
                    expected[5] |= 4;
                }
                assert_eq!(*pixel, expected);
            }
        }
    }
    check::<6>(37, 4);
    check::<15>(32, 5);
    check::<15>(797, 701);
}

/// # Safety
/// Pixels contain width * height initialized records of stride 6 or 15
/// and do not overlap the input masks. Every mask covers width * height
/// Boolean bytes. A null eligible pointer omits the UV guide.
#[no_mangle]
pub unsafe extern "C" fn arachne_finish_material_preview_v1(
    pixels: *mut u8, width: usize, height: usize, stride: usize,
    protected: *const u8, conflict: *const u8, written: *const u8, eligible: *const u8,
) {
    let count = width * height;
    let (protected, conflict, written, eligible) = unsafe {
        (from_raw_parts(protected, count), from_raw_parts(conflict, count),
         from_raw_parts(written, count), (!eligible.is_null()).then(|| from_raw_parts(eligible, count)))
    };
    if stride == 6 {
        let pixels = unsafe { from_raw_parts_mut(pixels.cast::<[u8; 6]>(), count) };
        finish_live(pixels, width, height, protected, conflict, written, eligible);
    } else {
        let pixels = unsafe { from_raw_parts_mut(pixels.cast::<[u8; 15]>(), count) };
        finish_live(pixels, width, height, protected, conflict, written, eligible);
    }
}

#[repr(C)]
pub struct MaterialChannel {
    ink: GraphSamples,
    alpha: GraphSamples,
    overlay: GraphSamples,
    overlay_alpha: GraphSamples,
    column: usize,
    components: usize,
    opacity: f64,
    mode: u8,
    normalize_ink: bool,
    rotate: bool,
    weak_overlay: bool,
    complement: f32,
}

#[repr(C)]
pub struct MaterialLayer {
    mask: GraphSamples,
    decal_alpha: GraphSamples,
    opacity: f64,
    cos: f64,
    sin: f64,
    mark_coverage: bool,
    strokes: bool,
    input_only: bool,
}

#[repr(C)]
pub struct AnchorTiles {
    coverage: *mut f32,
    luminance: *mut f32,
}

macro_rules! prepare_ink {
    ($channel:expr, $ty:ty, $row:expr, $components:expr, $divisor:expr, $rotation:expr) => {{
        let field = &$channel.ink;
        let mut ink =
            std::array::from_fn::<_, $components, _>(|i| unsafe { field.sample::<$ty>($row, i) });
        if $channel.normalize_ink {
            let alpha = $divisor as $ty;
            ink = if alpha > 0.0 {
                ink.map(|component| component / alpha)
            } else {
                [0.0; $components]
            };
        }
        if $channel.rotate && $components == 3 {
            let (cos, sin) = ($rotation.cos as $ty, $rotation.sin as $ty);
            let (x, y) = (ink[0] - 0.5, ink[1] - 0.5);
            ink[0] = x * cos + y * sin + 0.5;
            ink[1] = -x * sin + y * cos + 0.5;
        }
        if !$channel.overlay.samples.is_null() {
            let alpha = unsafe { $channel.overlay_alpha.sample::<f32>($row, 0) };
            for (component, ink) in ink.iter_mut().enumerate() {
                let drawing = unsafe { $channel.overlay.sample::<f32>($row, component) };
                *ink = *ink * ((1.0 - alpha) as $ty) + (drawing * alpha) as $ty;
            }
        }
        ink
    }};
}

// Narrow channels round after each adjustment, even for broadcast fills.
fn apply_levels<T: Copy + Into<f64>, const C: usize>(
    mut ink: [T; C],
    levels: &[(Levels, f64)],
    convert: impl Fn(f64) -> T,
) -> [T; C] {
    for &(level, amount) in levels {
        ink = ink.map(|v| convert(level.adjust(v.into(), amount)));
    }
    ink
}

fn mix<const C: usize>(backdrop: &mut [f32], ink: [f64; C], weight: f64) {
    for (back, ink) in backdrop.iter_mut().zip(ink) {
        *back = (f64::from(*back) * (1.0 - weight) + ink * weight) as f32;
    }
}

fn write_channel<const C: usize, const WIDE: bool>(
    target: &mut [[f32; WIDTH]],
    written: &mut [u8],
    ids: &[isize],
    weights: &[f64],
    row_start: usize,
    layer: &MaterialLayer,
    channel: &MaterialChannel,
    anchors: &AnchorTiles,
    levels: &[(Levels, f64)],
) {
    let (blend32, blend64) = select_channel_blend(if channel.mode == NORMAL_COMBINE {
        NORMAL
    } else {
        channel.mode
    });
    let has_alpha = !channel.alpha.samples.is_null();
    let anchor_color = C == 3 && channel.column == 0 && layer.strokes;
    for (i, (&id, &coverage)) in ids.iter().zip(weights).enumerate() {
        // Empty fill texels leave the backdrop untouched. Stroke layers can
        // still write anchor data at zero coverage, so keep their full path.
        if !layer.strokes && coverage == 0.0 {
            continue;
        }
        let row = row_start + i;
        let id = id as usize;
        let alpha = if has_alpha {
            unsafe { channel.alpha.scalar_f64(row) }
        } else {
            1.0
        };
        let weight = coverage * channel.opacity;
        let weight = if has_alpha { weight * alpha } else { weight };
        let divisor = if channel.normalize_ink && channel.column == 0 && !layer.strokes {
            unsafe { layer.decal_alpha.scalar_f64(row) }
        } else {
            alpha
        };
        let backdrop = &mut target[id][channel.column..channel.column + C];
        let ink = if WIDE {
            let ink = prepare_ink!(channel, f64, row, C, divisor, layer);
            let ink = apply_levels(ink, levels, |v| v);
            blend_prepared(ink, backdrop, channel, blend64, combine_normal64)
        } else {
            let ink = prepare_ink!(channel, f32, row, C, divisor, layer);
            let ink = apply_levels(ink, levels, |v| v as f32);
            if anchor_color {
                if !anchors.coverage.is_null() {
                    unsafe {
                        *anchors.coverage.add(id) = weight as f32;
                    }
                }
                if !anchors.luminance.is_null() {
                    let color = [ink[0], ink[1], ink[2]].map(f64::from);
                    unsafe {
                        *anchors.luminance.add(id) = (weight * linear_luminance64(color)) as f32;
                    }
                }
            }
            if layer.input_only {
                continue;
            }
            if channel.weak_overlay {
                let back = backdrop[0];
                let adjusted = if back <= 0.5 {
                    2.0 * back * ink[0]
                } else {
                    1.0 - 2.0 * (1.0 - back) * channel.complement
                };
                std::array::from_fn(|_| f64::from(adjusted))
            } else {
                blend_prepared(ink, backdrop, channel, blend32, combine_normal32)
            }
        };
        if layer.input_only {
            continue;
        }
        if layer.strokes && weight > 0.0 {
            written[id] = 1;
        }
        mix(backdrop, ink, weight);
    }
}

fn blend_prepared<T: Copy + From<f32> + Into<f64>, const C: usize>(
    ink: [T; C],
    backdrop: &[f32],
    channel: &MaterialChannel,
    blend: impl Fn(T, T) -> T,
    normal: impl Fn([f32; 3], [T; 3]) -> [f64; 3],
) -> [f64; C] {
    if channel.mode == NORMAL_COMBINE {
        let value = normal(
            [backdrop[0], backdrop[1], backdrop[2]],
            [ink[0], ink[1], ink[2]],
        );
        std::array::from_fn(|c| value[c])
    } else {
        std::array::from_fn(|c| blend(T::from(backdrop[c]), ink[c]).into())
    }
}

/// Blend all enabled channels of one prepared layer and publish its anchor tiles.
///
/// # Safety
/// Target and flags contain target_len elements. Every ID is in this range.
/// The enabled input descriptors are strided, aligned f32/f64 samples with
/// count rows or a broadcast row. Channel columns are part of the 14-channel
/// layout. A stroke has f32 ink and alpha. A decal uses f64 premultiplied color.
/// Optional anchors have target_len writable entries and all mutable buffers
/// are disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_mix_material_layer_v1(
    target: *mut [f32; WIDTH],
    written: *mut u8,
    target_len: usize,
    ids: *const isize,
    count: usize,
    layer: &MaterialLayer,
    channels: *const MaterialChannel,
    channel_count: usize,
    anchors: &AnchorTiles,
) -> bool {
    let ids = unsafe { from_raw_parts(ids, count) };
    if ids.iter().any(|&id| id as usize >= target_len) {
        return false;
    }
    let target = unsafe { from_raw_parts_mut(target, target_len) };
    let written = unsafe { from_raw_parts_mut(written, target_len) };
    let channels = unsafe { from_raw_parts(channels, channel_count) };
    // Keep the destination and common opacity weights hot across channel passes.
    const BLOCK: usize = 2048;
    let mut weights = [0.0; BLOCK];
    for (block, ids) in ids.chunks(BLOCK).enumerate() {
        let start = block * BLOCK;
        let weights = &mut weights[..ids.len()];
        for (i, (weight, &id)) in weights.iter_mut().zip(ids).enumerate() {
            let row = start + i;
            *weight = layer.opacity;
            if !layer.decal_alpha.samples.is_null() {
                *weight *= unsafe { layer.decal_alpha.scalar_f64(row) };
            }
            *weight *= unsafe { layer.mask.scalar_f64(row) };
            if layer.mark_coverage && *weight > 0.0 {
                written[id as usize] = 1;
            }
        }
        for channel in channels {
            match (channel.components, channel.ink.kind) {
                (1, 0) => write_channel::<1, false>(
                    target, written, ids, weights, start, layer, channel, anchors, &[],
                ),
                (1, 1) => write_channel::<1, true>(
                    target, written, ids, weights, start, layer, channel, anchors, &[],
                ),
                (3, 0) => write_channel::<3, false>(
                    target, written, ids, weights, start, layer, channel, anchors, &[],
                ),
                (3, 1) => write_channel::<3, true>(
                    target, written, ids, weights, start, layer, channel, anchors, &[],
                ),
                _ => return false,
            }
        }
    }
    true
}

#[cfg(test)]
mod fill_tests {
    use super::*;

    #[test]
    fn plain_strokes_match_anchor_replay_with_repeated_and_transparent_samples() {
        fn verify<const C: usize>(column: usize) {
            let mut blend = FillBlend::new(column, 0.713, "normal", None).unwrap();
            let ids = [3, 1, 3, 4, 2, 3, 3, 0];
            let weights = [0.74, 0., 0.6, 1.0, 0.01, 0., 1., 0.15];
            let alpha = [0.5, 1., 0.8, 0., 0.32, -0., 0.7, 0.01];
            let values = std::array::from_fn::<_, 8, _>(|i| {
                std::array::from_fn::<_, C, _>(|j| alpha[i] * ((i + j * 3) % 11) as f32 / 11.)
            });
            for _ in 0..3 {
                let render = |mut anchors: PaintAnchors| {
                    let mut pixels = [[0.14; WIDTH]; 5];
                    let mut written = [0, 1, 0, 0, 0];
                    blend.apply_stroke::<C>(&mut pixels, &mut written, &ids, &weights,
                        &alpha, values.as_flattened(), &mut anchors, false);
                    (pixels.map(|p| p.map(f32::to_bits)), written)
                };
                assert_eq!(render(PaintAnchors::default()), render(PaintAnchors {
                    coverage: Some(vec![0.; 5]), ..Default::default()
                }));
                blend.levels.push((Levels {
                    black: 0.02, white: 0.97, gamma: 1.34, low: 0.01, high: 0.79,
                }, 0.785));
            }
        }
        verify::<3>(6);
        verify::<3>(0);
    }

    #[test]
    fn varying_normal_fills_match_generic_mix_at_repeated_and_masked_pixels() {
        fn verify<const C: usize>(column: usize) {
            let ids = std::array::from_fn::<_, 37, _>(|i| (i * 3 % 4) as isize);
            let mut weights = [-0.; 37];
            weights[15] = 1.;
            weights[32..].copy_from_slice(&[0.75, 0.612, 0.001, 0., 0.995]);
            let source = [[0.379; WIDTH]; 4];
            let overlay = DocumentSamples { values: vec![[0.; C]; ids.len()], alpha: vec![0.; ids.len()] };
            let graph = std::array::from_fn::<_, 37, _>(|i| {
                std::array::from_fn::<_, WIDTH, _>(|c| ((i * 17 + c * 11) % 53) as f32 / 53.)
            });
            let narrow = graph.map(|row| std::array::from_fn::<_, C, _>(|c| row[column + c]));
            let wide = narrow.map(|row| row.map(|v| f64::from(v) + 1e-8));
            let mut blend = FillBlend::new(column, 0.741, "normal", None).unwrap();
            for _ in 0..3 {
                for (direct, generic) in [
                    (FillSamples::<C>::Graph(&graph), FillSamples::<C>::Graph(&graph)),
                    (FillSamples::Narrow(&narrow), FillSamples::Narrow(&narrow)),
                    (FillSamples::Wide(&wide), FillSamples::Wide(&wide)),
                ] {
                    let (mut actual, mut expected) = (source, source);
                    blend.apply(&mut actual, &ids, &weights, direct, None);
                    // A transparent document forces the generic strided path.
                    blend.apply_overlay(&mut expected, &ids, &weights, generic, &overlay);
                    assert_eq!(actual.map(|p| p.map(f32::to_bits)), expected.map(|p| p.map(f32::to_bits)));
                }
                blend.levels.push((Levels {
                    black: 0.02, white: 0.97, gamma: 1.34, low: 0.01, high: 0.79,
                }, 0.785));
            }
        }
        verify::<1>(13);
        verify::<3>(6);
    }

    fn check<const C: usize>(mut blend: FillBlend, sample: [f64; C]) {
        let ids = [4, 1, 5, 1, 3, 2, 3];
        let weights = [0., 1., 0.75, 0.612, 0.001, 0., 0.995];
        let source = std::array::from_fn::<_, 6, _>(|i| {
            std::array::from_fn::<_, WIDTH, _>(|c| ((i * 17 + c * 11) % 53) as f32 / 53.)
        });
        let narrow = sample.map(|v| v as f32);
        for _ in 0..3 {
            for (single, repeated) in [
                (FillSamples::Wide(&[sample]), FillSamples::Wide(&[sample; 7])),
                (FillSamples::Narrow(&[narrow]), FillSamples::Narrow(&[narrow; 7])),
            ] {
                let (mut actual, mut expected) = (source, source);
                blend.apply(&mut actual, &ids, &weights, single, None);
                blend.apply(&mut expected, &ids, &weights, repeated, None);
                assert_eq!(actual.map(|p| p.map(f32::to_bits)), expected.map(|p| p.map(f32::to_bits)));
            }
            blend.levels.push((Levels {
                black: 0.02, white: 0.97, gamma: 1.34, low: 0.01, high: 0.79,
            }, 0.785));
        }
    }

    #[test]
    fn broadcast_fills_match_repeated_samples_bit_for_bit() {
        for opacity in [0., 0.8317, 1.] {
            check(FillBlend::new(0, opacity, "normal", None).unwrap(), [0.61937, 0.21, 0.945]);
            check(FillBlend::new(13, opacity, "normal", None).unwrap(), [0.376489]);
            check(FillBlend::new(6, opacity, "normal", Some([0., 1.])).unwrap(), [0.72, 0.49, 1.]);
            check(FillBlend::new(2, opacity, "multiply", None).unwrap(), [0.1837]);
        }
    }
}

#[test]
fn packed_material_runs_match_independent_pixels_for_mixed_maps_and_tails() {
    fn check<const STRIDE: usize>(source: &[WorkingPixel]) {
        for normalize in [false, true] {
            let mut actual = vec![[255; STRIDE]; source.len()];
            pack_material_pixels(source, &mut actual, normalize);
            for (src, packed) in source.iter().zip(actual) {
                let mut reference = [[255; STRIDE]];
                pack_material_pixels(std::slice::from_ref(src), &mut reference, normalize);
                assert_eq!(packed, reference[0]);
            }
        }
    }
    let mut pixels = vec![[0.5; WIDTH]; 64 * 4 + 17];
    for (i, p) in pixels[64..128].iter_mut().enumerate() {
        p[i % 5] = i as f32 / 64.;
    }
    for (i, p) in pixels[128..192].iter_mut().enumerate() {
        p[5 + i % 9] = i as f32 / 64.;
    }
    pixels[255][13] = 0.01;
    pixels[256..].fill([0.936; WIDTH]);
    check::<6>(&pixels);
    check::<14>(&pixels);
    check::<15>(&pixels);
    pixels[1][5] = 0.2;
    check::<15>(&pixels);
}
