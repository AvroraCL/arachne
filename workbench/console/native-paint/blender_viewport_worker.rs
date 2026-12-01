//! Host one Cycles viewport on Blender's main thread.

use crate::{
    blender_api::{Api, Method, Object, Py, Result},
    blender_viewport_frame, blender_viewport_session,
    cycles_capture::{poll_delay, FramePublisher},
    cycles_worker_window::hide_worker_windows,
    registration_cache::write_error,
};
use serde_json::{json, Value};
use std::{
    ffi::{c_void, CStr},
    io::{self, Write},
    path::PathBuf,
    ptr::{null_mut, NonNull},
    sync::OnceLock,
};

static API: OnceLock<Api> = OnceLock::new();
const PUBLISHER: &CStr = c"arachne.ViewportPublisher";
static TICK: Method = Method::new(c"arachne_viewport_tick", tick, false);
static REDRAW_FIRST: Method = Method::new(c"arachne_viewport_redraw_first", redraw_first, false);
static REDRAW: Method = Method::new(c"arachne_viewport_redraw", redraw_sample, false);
static HIDE: Method = Method::new(c"arachne_viewport_hide_windows", hide, false);
static DRAW: Method = Method::new(c"arachne_viewport_draw", draw, true);

pub(crate) fn emit(event: Value) -> Result<()> {
    writeln!(io::stdout().lock(), "ARACHNE_CYCLES_VIEW {event}")?;
    Ok(())
}

fn fatal(api: &Api, error: Box<dyn std::error::Error>) -> ! {
    let message = api
        .error_message()
        .ok()
        .flatten()
        .unwrap_or_else(|| error.to_string());
    let _ = emit(json!({"kind": "error", "message": message}));
    std::process::exit(1)
}

// The live state retains the capsule on Blender's main thread. Borrow the
// publisher only while executing Rust code that cannot re-enter Blender.
pub(crate) fn publisher(api: &Api, state: &Object<'_>) -> Result<NonNull<FramePublisher>> {
    Ok(api
        .capsule_pointer(state.attr(c"publisher")?.raw(), PUBLISHER)?
        .cast())
}

unsafe extern "C" fn free_publisher(capsule: Py) {
    let api = API.get().unwrap();
    if let Ok(pointer) = api.capsule_pointer(capsule, PUBLISHER) {
        // This named capsule was created with the sole Box::into_raw below.
        drop(unsafe { Box::from_raw(pointer.cast::<FramePublisher>().as_ptr()) });
    }
}

pub(crate) fn record_command(
    api: &Api,
    state: &Object<'_>,
    sequence: u64,
    revision: u64,
    skip: bool,
) -> Result<()> {
    unsafe { publisher(api, state)?.as_mut() }.command(sequence, revision, skip);
    Ok(())
}

fn register<'py>(
    api: &'py Api,
    state: &Object<'py>,
    callback: &'static Method,
    delay: f64,
    persistent: bool,
) -> Result<()> {
    api.import(c"bpy")?
        .attr(c"app")?
        .attr(c"timers")?
        .attr(c"register")?
        .call(
            &[&api.callback(callback, state)?],
            &[
                (c"first_interval", &api.number(delay)?),
                (c"persistent", &api.boolean(persistent)?),
            ],
        )?;
    Ok(())
}

pub(crate) fn defer_redraw<'py>(api: &'py Api, state: &Object<'py>, first: bool) -> Result<()> {
    let delay = unsafe { publisher(api, state)?.as_mut() }.schedule_redraw(first);
    if let Some(delay) = delay {
        register(
            api,
            state,
            if first { &REDRAW_FIRST } else { &REDRAW },
            delay,
            false,
        )?;
    }
    Ok(())
}

pub(crate) fn schedule_hide<'py>(api: &'py Api, state: &Object<'py>) -> Result<()> {
    register(api, state, &HIDE, 0.01, false)
}

fn poll(api: &Api, state: &Object<'_>) -> Result<f64> {
    let has_device = state.attr(c"device")?.truth()?;
    let mut exists = false;
    let request = unsafe { publisher(api, state)?.as_mut() }.poll(has_device, &mut exists)?;
    if let Some((plan, bytes)) = request {
        if state.attr(c"debug")?.truth()? {
            writeln!(io::stdout().lock(), "Viewport command received")?;
        }
        blender_viewport_session::update(api, state, plan, &bytes)?;
    }
    Ok(poll_delay(exists, state.attr(c"paused")?.truth()?))
}

// Blender passes the bound state back to each callback with the GIL held.
unsafe extern "C" fn tick(state: Py, _: Py) -> Py {
    let api = API.get().unwrap();
    let result = (|| {
        let state = unsafe { api.borrow(state) }?;
        api.number(poll(api, &state)?)
    })();
    result.unwrap_or_else(|error| fatal(api, error)).into_raw()
}

unsafe fn redraw(state: Py, first: bool) -> Py {
    let api = API.get().unwrap();
    let result = (|| {
        let state = unsafe { api.borrow(state) }?;
        let paused = state.attr(c"paused")?.truth()?;
        if unsafe { publisher(api, &state)?.as_mut() }.redraw_ready(first, paused) {
            let area = state.attr(c"area")?;
            if area.truth()? {
                area.method(c"tag_redraw", &[])?;
            }
        }
        state.attr(c"none")
    })();
    result.unwrap_or_else(|error| fatal(api, error)).into_raw()
}

unsafe extern "C" fn redraw_first(state: Py, _: Py) -> Py {
    unsafe { redraw(state, true) }
}

unsafe extern "C" fn redraw_sample(state: Py, _: Py) -> Py {
    unsafe { redraw(state, false) }
}

unsafe extern "C" fn hide(state: Py, _: Py) -> Py {
    let api = API.get().unwrap();
    let result = (|| {
        let state = unsafe { api.borrow(state) }?;
        if hide_worker_windows() && state.attr(c"debug")?.truth()? {
            writeln!(io::stdout().lock(), "Worker windows hidden")?;
        }
        state.attr(c"none")
    })();
    result.unwrap_or_else(|error| fatal(api, error)).into_raw()
}

unsafe extern "C" fn draw(state: Py, args: Py) -> Py {
    let api = API.get().unwrap();
    let before_capture = (|| {
        let state = unsafe { api.borrow(state) }?;
        let args = unsafe { api.borrow(args) }?;
        let engine = args.index(0)?;
        let context = args.index(1)?;
        let depsgraph = args.index(2)?;
        state
            .attr(c"native_draw")?
            .call(&[&engine, &context, &depsgraph], &[])?;
        Ok((state, engine, context))
    })();
    let (state, engine, context) = match before_capture {
        Ok(values) => values,
        Err(_) if api.error_pending() => return null_mut(),
        Err(error) => fatal(api, error),
    };
    let result = (|| {
        let session = engine.attr(c"session")?.stringify()?;
        blender_viewport_frame::capture(api, &state, &context, &session)?;
        state.attr(c"none")
    })();
    result.unwrap_or_else(|error| fatal(api, error)).into_raw()
}

pub(crate) fn install_draw_hook<'py>(api: &'py Api, state: &Object<'py>) -> Result<()> {
    let class = api.import(c"cycles")?.attr(c"CyclesRender")?;
    let current = class
        .attr(c"__dict__")?
        .method(c"get", &[&api.string("view_draw")?])?;
    if current.raw() != state.attr(c"draw_hook")?.raw() {
        state.set(c"native_draw", &class.attr(c"view_draw")?)?;
        // Blender's RNA trampoline reads the Python function's positional arity.
        let builtins = api.import(c"builtins")?;
        let bindings = builtins
            .attr(c"dict")?
            .call(&[], &[(c"draw", &api.callback(&DRAW, state)?)])?;
        let hook = builtins.method(
            c"eval",
            &[
                &api.string("lambda self, context, depsgraph: draw(self, context, depsgraph)")?,
                &bindings,
            ],
        )?;
        class.set(c"view_draw", &hook)?;
        state.set(c"draw_hook", &hook)?;
    }
    Ok(())
}

fn boot(api: &Api, folder: PathBuf) -> Result<()> {
    let bpy = api.import(c"bpy")?;
    let yes = api.boolean(true)?;
    let no = api.boolean(false)?;
    bpy.attr(c"context")?
        .attr(c"preferences")?
        .attr(c"view")?
        .set(c"show_splash", &no)?;
    let state = api.import(c"types")?.method(c"SimpleNamespace", &[])?;
    let none = api.import(c"builtins")?.attr(c"None")?;
    for field in [
        c"none",
        c"area",
        c"camera",
        c"image",
        c"revision",
        c"options",
        c"original_material",
        c"material",
        c"device",
        c"native_session",
        c"session_id",
        c"draw_hook",
    ] {
        state.set(field, &none)?;
    }
    state.set(c"sequence", &api.integer(0)?)?;
    state.set(c"paused", &yes)?;
    state.set(c"fit_border", &yes)?;
    state.set(c"window_hidden", &no)?;
    let debug = std::env::var_os("ARACHNE_CYCLES_DEBUG").is_some_and(|value| value == "1");
    state.set(c"debug", &api.boolean(debug)?)?;
    let mut publisher = Box::new(FramePublisher::new(folder));
    let pointer = (&mut *publisher as *mut FramePublisher).cast();
    let capsule = unsafe { api.capsule(pointer, PUBLISHER, free_publisher) }?;
    let _ = Box::into_raw(publisher);
    state.set(c"publisher", &capsule)?;
    if debug {
        let version = bpy.attr(c"app")?.attr(c"version_string")?;
        writeln!(
            io::stdout().lock(),
            "Worker initialized {}",
            version.text()?
        )?;
    }
    if let Err(error) = poll(api, &state) {
        fatal(api, error);
    }
    register(api, &state, &TICK, poll_delay(false, true), true)
}

/// # Safety
/// Blender calls once in its disposable viewport process on the main thread
/// with the GIL held. The directory is a NUL-terminated UTF-8 path.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_viewport_worker_v1(
    python: *mut c_void,
    folder: *const std::ffi::c_char,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let api = unsafe { Api::load(python) }?;
        API.set(api).map_err(|_| "Cycles 视口工作进程已经初始化")?;
        let api = API.get().unwrap();
        let folder = unsafe { CStr::from_ptr(folder) }.to_str()?;
        let result = boot(api, PathBuf::from(folder));
        if api.error_pending() {
            return Ok(()); // PyDLL propagates the original exception.
        }
        result
    })();
    write_error(result, error, capacity)
}
