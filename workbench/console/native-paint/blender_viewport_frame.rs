//! Read back and publish the camera region of Blender's rendered viewport.

use crate::{
    blender_api::{Api, Object, Py, Result},
    cycles_capture::{capture_geometry, Capture, FramePublisher},
    registration_cache::write_error,
};
use serde_json::json;
use std::{
    ffi::c_void,
    io::{self, Write},
    ptr::NonNull,
    time::Instant,
};

fn redraw(state: &Object<'_>, api: &Api, first: bool) -> Result<()> {
    state
        .attr(c"defer_redraw")?
        .call(&[], &[(c"first_frame", &api.boolean(first)?)])?;
    Ok(())
}

fn rectangle(
    api: &Api,
    context: &Object<'_>,
    camera: &Object<'_>,
    frame: [u32; 2],
    fit: bool,
) -> Result<Option<Capture>> {
    let region = context.attr(c"region")?;
    let region_view = context.attr(c"region_data")?;
    let scene = context.attr(c"scene")?;
    let bounds = camera
        .attr(c"data")?
        .attr(c"view_frame")?
        .call(&[], &[(c"scene", &scene)])?;
    let matrix = camera.attr(c"matrix_world")?;
    let project = api
        .import(c"bpy_extras.view3d_utils")?
        .attr(c"location_3d_to_region_2d")?;
    let none = api.import(c"builtins")?.attr(c"None")?;
    let mut corners = [[0.; 2]; 4];
    let bounds = bounds.items()?;
    if bounds.len() != corners.len() {
        return Err("Cycles 取景边界无效".into());
    }
    for (corner, point) in corners.iter_mut().zip(&bounds) {
        let point = matrix.matrix_multiply(point)?;
        let device = project.call(&[&region, &region_view, &point], &[])?;
        if device.raw() == none.raw() {
            return Ok(None);
        }
        *corner = [device.index(0)?.float()?, device.index(1)?.float()?];
    }
    let width = u32::try_from(region.attr(c"width")?.unsigned()?)?;
    let height = u32::try_from(region.attr(c"height")?.unsigned()?)?;
    Ok(capture_geometry(&corners, [width, height], frame, fit))
}

fn encoded_image<'py>(
    api: &'py Api,
    bpy: &Object<'py>,
    state: &Object<'py>,
    width: u32,
    height: u32,
) -> Result<Object<'py>> {
    let mut image = state.attr(c"image")?;
    let width_arg = api.integer(width.into())?;
    let height_arg = api.integer(height.into())?;
    if !image.truth()? {
        let yes = api.boolean(true)?;
        image = bpy.attr(c"data")?.attr(c"images")?.attr(c"new")?.call(
            &[&api.string("Arachne Viewport Frame")?],
            &[
                (c"width", &width_arg),
                (c"height", &height_arg),
                (c"alpha", &yes),
                (c"float_buffer", &yes),
            ],
        )?;
        state.set(c"image", &image)?;
    } else {
        let size = image.attr(c"size")?;
        if size.index(0)?.unsigned()? != u64::from(width)
            || size.index(1)?.unsigned()? != u64::from(height)
        {
            image.method(c"scale", &[&width_arg, &height_arg])?;
        }
    }
    Ok(image)
}

// The Python window owns the publisher. Its draw and timer callbacks are on
// Blender's main thread. No mutable publisher borrow may span a call into bpy.
unsafe fn capture<'py>(
    api: &'py Api,
    state: &Object<'py>,
    context: &Object<'py>,
    native_session: &Object<'py>,
) -> Result<()> {
    let sequence = state.attr(c"sequence")?.unsigned()?;
    if sequence == 0 || state.attr(c"paused")?.truth()? {
        return Ok(());
    }
    let area = context.attr(c"area")?;
    if !area.truth()? || area.pointer()? != state.attr(c"area")?.pointer()? {
        return Ok(());
    }
    let bpy = api.import(c"bpy")?;
    if !state.attr(c"window_hidden")?.truth()? {
        state.set(c"window_hidden", &api.boolean(true)?)?;
        bpy.attr(c"app")?.attr(c"timers")?.attr(c"register")?.call(
            &[&state.attr(c"hide_worker_windows")?],
            &[(c"first_interval", &api.number(0.01)?)],
        )?;
    }
    let mut publisher = NonNull::new(
        usize::try_from(state.attr(c"publisher")?.unsigned()?)? as *mut FramePublisher
    )
    .ok_or("Cycles 视口帧目录无效")?;
    let gate = unsafe { publisher.as_mut() }.capture(Instant::now());
    if gate != 0 {
        return redraw(state, api, gate == 1);
    }
    let fb = api
        .import(c"gpu")?
        .attr(c"state")?
        .method(c"active_framebuffer_get", &[])?;
    let viewport = fb.method(c"viewport_get", &[])?;
    let frame = [
        u32::try_from(viewport.index(2)?.unsigned()?)?,
        u32::try_from(viewport.index(3)?.unsigned()?)?,
    ];
    let fit = state.attr(c"fit_border")?.truth()?;
    let Some(crop) = rectangle(api, context, &state.attr(c"camera")?, frame, fit)? else {
        return Ok(());
    };
    if fit {
        context
            .attr(c"region_data")?
            .set(c"view_camera_zoom", &api.number(crop.zoom)?)?;
        state.set(c"fit_border", &api.boolean(false)?)?;
        unsafe { publisher.as_mut() }.skip_draw();
        return redraw(state, api, true);
    }
    let x = viewport.index(0)?.signed()? + i64::from(crop.left);
    let y = viewport.index(1)?.signed()? + i64::from(crop.bottom);
    let [width, height] = [crop.width, crop.height];
    let pixels = fb.method(
        c"read_color",
        &[
            &api.integer(x)?,
            &api.integer(y)?,
            &api.integer(width.into())?,
            &api.integer(height.into())?,
            &api.integer(4)?,
            &api.integer(0)?,
            &api.string("FLOAT")?,
        ],
    )?;
    let pixel_count = usize::try_from(u64::from(width) * u64::from(height))?
        .checked_mul(4)
        .ok_or("Cycles 帧分辨率无效")?;
    pixels.set(c"dimensions", &api.integer(i64::try_from(pixel_count)?)?)?;
    let pixels = pixels.memoryview()?;
    let number = pixels.borrow_pixels(pixel_count, |data| {
        unsafe { publisher.as_mut() }.reserve(data)
    })?;
    if number == 0 {
        return Ok(());
    }
    let image = encoded_image(api, &bpy, state, width, height)?;
    image.attr(c"pixels")?.method(c"foreach_set", &[&pixels])?;
    let file = unsafe { publisher.as_ref() }.path(number);
    let file = api.string(file.to_str().ok_or("Cycles 视口帧路径无效")?)?;
    image
        .attr(c"save_render")?
        .call(&[&file], &[(c"scene", &context.attr(c"scene")?)])?;
    let Some(digest) = unsafe { publisher.as_mut() }
        .finish(width, height)
        .map_err(|error| format!("无法读取 Cycles 视口 PNG：{error}"))?
    else {
        return Ok(());
    };
    let previous = state.attr(c"native_session")?;
    if !previous.truth()? || previous.text()? != native_session.text()? {
        state.set(c"native_session", native_session)?;
        state.set(
            c"session_id",
            &api.string(&uuid::Uuid::new_v4().simple().to_string())?,
        )?;
    }
    let frame = json!({
        "kind": "frame", "sequence": sequence, "revision": state.attr(c"revision")?.unsigned()?,
        "number": number, "width": width, "height": height,
        "device": state.attr(c"device")?.text()?, "quality": state.attr(c"options")?.text()?,
        "session": state.attr(c"session_id")?.text()?, "sha256": digest,
    });
    writeln!(io::stdout().lock(), "ARACHNE_CYCLES_VIEW {frame}")?;
    Ok(())
}

/// # Safety
/// Call on Blender's main thread with the GIL held and live CPython and
/// Python objects. The viewport owns a live FramePublisher. Error is writable
/// for the stated capacity.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_viewport_frame_v1(
    python: *mut c_void,
    viewport: Py,
    context: Py,
    session: Py,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let api = unsafe { Api::load(python) }?;
        let viewport = unsafe { api.borrow(viewport) }?;
        let context = unsafe { api.borrow(context) }?;
        let session = unsafe { api.borrow(session) }?;
        let result = unsafe { capture(&api, &viewport, &context, &session) };
        if api.error_pending() {
            return Ok(()); // PyDLL raises the original Blender exception.
        }
        result
    })();
    write_error(result, error, capacity)
}
