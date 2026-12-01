//! Build the legacy demo through Blender's in-process Python C API.

use crate::{
    demo_glb::{demo_uv, COVER, FACES, HOUSING},
    legacy_demo::MATERIAL,
    registration_cache::write_error,
};
use serde_json::{json, Value};
use std::ffi::{c_char, c_int, c_void, CStr};
use std::mem::ManuallyDrop;
use std::path::Path;
use std::ptr::{null_mut, NonNull};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Py = *mut c_void;
type Name = *const c_char;

macro_rules! python_api {
    ($( $field:ident : $signature:ty = $symbol:literal ),+ $(,)?) => {
        struct Api { $( $field: $signature, )+ }

        impl Api {
            unsafe fn load(handle: *mut c_void) -> Result<Self> {
                #[cfg(unix)]
                use libloading::os::unix::Library;
                #[cfg(windows)]
                use libloading::os::windows::Library;
                // CPython owns this handle. Borrow it for symbol lookup only.
                let library = ManuallyDrop::new(unsafe { Library::from_raw(handle) });
                Ok(Self {
                    $( $field: *unsafe { library.get::<$signature>($symbol) }?, )+
                })
            }
        }
    };
}

python_api! {
    import: unsafe extern "C" fn(Name) -> Py = b"PyImport_ImportModule",
    unicode: unsafe extern "C" fn(Name, isize) -> Py = b"PyUnicode_FromStringAndSize",
    getattr: unsafe extern "C" fn(Py, Name) -> Py = b"PyObject_GetAttrString",
    setattr: unsafe extern "C" fn(Py, Name, Py) -> c_int = b"PyObject_SetAttrString",
    getitem: unsafe extern "C" fn(Py, Py) -> Py = b"PyObject_GetItem",
    call: unsafe extern "C" fn(Py, Py, Py) -> Py = b"PyObject_Call",
    tuple: unsafe extern "C" fn(isize) -> Py = b"PyTuple_New",
    tuple_item: unsafe extern "C" fn(Py, isize, Py) -> c_int = b"PyTuple_SetItem",
    dictionary: unsafe extern "C" fn() -> Py = b"PyDict_New",
    dictionary_item: unsafe extern "C" fn(Py, Name, Py) -> c_int = b"PyDict_SetItemString",
    incref: unsafe extern "C" fn(Py) = b"Py_IncRef",
    decref: unsafe extern "C" fn(Py) = b"Py_DecRef",
}

const BLENDER_ERROR: &str = "Blender 无法应用示例场景";

impl Api {
    fn own(&self, pointer: Py) -> Result<Object<'_>> {
        let pointer = NonNull::new(pointer).ok_or(BLENDER_ERROR)?;
        Ok(Object { api: self, pointer })
    }

    fn import(&self, name: &CStr) -> Result<Object<'_>> {
        self.own(unsafe { (self.import)(name.as_ptr()) })
    }

    fn string(&self, value: &str) -> Result<Object<'_>> {
        self.own(unsafe { (self.unicode)(value.as_ptr().cast(), value.len() as isize) })
    }
}

struct Object<'py> {
    api: &'py Api,
    pointer: NonNull<c_void>,
}

impl Drop for Object<'_> {
    fn drop(&mut self) {
        unsafe { (self.api.decref)(self.pointer.as_ptr()) };
    }
}

impl<'py> Object<'py> {
    fn raw(&self) -> Py {
        self.pointer.as_ptr()
    }

    fn attr(&self, name: &CStr) -> Result<Self> {
        self.api
            .own(unsafe { (self.api.getattr)(self.raw(), name.as_ptr()) })
    }

    fn set(&self, name: &CStr, value: &Self) -> Result<()> {
        check(unsafe { (self.api.setattr)(self.raw(), name.as_ptr(), value.raw()) })
    }

    fn item(&self, index: &Self) -> Result<Self> {
        self.api
            .own(unsafe { (self.api.getitem)(self.raw(), index.raw()) })
    }

    fn call(&self, args: &[&Self], kwargs: &[(&CStr, &Self)]) -> Result<Self> {
        let api = self.api;
        let tuple = api.own(unsafe { (api.tuple)(args.len() as isize) })?;
        for (i, value) in args.iter().enumerate() {
            // PyTuple_SetItem takes ownership of this extra reference.
            unsafe { (api.incref)(value.raw()) };
            check(unsafe { (api.tuple_item)(tuple.raw(), i as isize, value.raw()) })?;
        }
        let dictionary = if kwargs.is_empty() {
            None
        } else {
            let dictionary = api.own(unsafe { (api.dictionary)() })?;
            for &(key, value) in kwargs {
                check(unsafe {
                    (api.dictionary_item)(dictionary.raw(), key.as_ptr(), value.raw())
                })?;
            }
            Some(dictionary)
        };
        let keywords = dictionary.as_ref().map_or(null_mut(), Object::raw);
        api.own(unsafe { (api.call)(self.raw(), tuple.raw(), keywords) })
    }

    fn method(&self, name: &CStr, args: &[&Self]) -> Result<Self> {
        self.attr(name)?.call(args, &[])
    }
}

fn check(status: c_int) -> Result<()> {
    if status == 0 {
        Ok(())
    } else {
        Err(BLENDER_ERROR.into())
    }
}

fn generate(api: &Api, folder: &Path) -> Result<()> {
    let bpy = api.import(c"bpy")?;
    let parse = api.import(c"json")?.attr(c"loads")?;
    let value = |value: Value| parse.call(&[&api.string(&value.to_string())?], &[]);
    let wm = bpy.attr(c"ops")?.attr(c"wm")?;
    let yes = value(json!(true))?;
    let no = value(json!(false))?;
    wm.attr(c"read_factory_settings")?
        .call(&[], &[(c"use_empty", &yes)])?;
    let scene = bpy.attr(c"context")?.attr(c"scene")?;
    let data = bpy.attr(c"data")?;
    let objects = scene.attr(c"collection")?.attr(c"objects")?;

    let material = data
        .attr(c"materials")?
        .method(c"new", &[&api.string(MATERIAL)?])?;
    material.set(c"use_nodes", &yes)?;
    let shader = material
        .attr(c"node_tree")?
        .attr(c"nodes")?
        .item(&api.string("Principled BSDF")?)?
        .attr(c"inputs")?;
    shader
        .item(&api.string("Base Color")?)?
        .set(c"default_value", &value(json!([0.18, 0.22, 0.27, 1]))?)?;
    shader
        .item(&api.string("Roughness")?)?
        .set(c"default_value", &value(json!(0.46))?)?;

    for (name, [[x, y, z], [mx, my, mz]], first_uv) in
        [("Housing", HOUSING, 0), ("Cover", COVER, 6)]
    {
        let name = api.string(name)?;
        let mesh = data.attr(c"meshes")?.method(c"new", &[&name])?;
        let vertices = value(json!([
            [x, y, z],
            [mx, y, z],
            [mx, my, z],
            [x, my, z],
            [x, y, mz],
            [mx, y, mz],
            [mx, my, mz],
            [x, my, mz]
        ]))?;
        mesh.method(
            c"from_pydata",
            &[&vertices, &value(json!([]))?, &value(json!(FACES))?],
        )?;
        mesh.attr(c"materials")?.method(c"append", &[&material])?;
        let uv = mesh
            .attr(c"uv_layers")?
            .attr(c"new")?
            .call(&[], &[(c"name", &api.string("UVMap")?)])?
            .attr(c"data")?;
        for (i, coordinates) in (first_uv..first_uv + FACES.len())
            .flat_map(demo_uv)
            .enumerate()
        {
            uv.item(&value(json!(i))?)?
                .set(c"uv", &value(json!(coordinates))?)?;
        }
        let object = data.attr(c"objects")?.method(c"new", &[&name, &mesh])?;
        objects.method(c"link", &[&object])?;
    }

    let world = data
        .attr(c"worlds")?
        .method(c"new", &[&api.string("Demo World")?])?;
    world.set(c"use_nodes", &yes)?;
    world
        .attr(c"node_tree")?
        .attr(c"nodes")?
        .item(&api.string("Background")?)?
        .attr(c"inputs")?
        .item(&value(json!(0))?)?
        .set(c"default_value", &value(json!([0.32, 0.36, 0.42, 1]))?)?;
    scene.set(c"world", &world)?;
    let key = api.string("Key")?;
    let lamp = data
        .attr(c"lights")?
        .method(c"new", &[&key, &api.string("AREA")?])?;
    lamp.set(c"energy", &value(json!(850))?)?;
    lamp.set(c"size", &value(json!(6))?)?;
    let light = data.attr(c"objects")?.method(c"new", &[&key, &lamp])?;
    objects.method(c"link", &[&light])?;
    light.set(c"location", &value(json!([0, -2, 5]))?)?;
    let path = |file| api.string(folder.join(file).to_str().ok_or("示例输出路径无效")?);
    wm.attr(c"save_as_mainfile")?.call(
        &[],
        &[
            (c"filepath", &path("demo.blend")?),
            (c"check_existing", &no),
        ],
    )?;

    let size = value(json!(32))?;
    let base = data.attr(c"images")?.attr(c"new")?.call(
        &[&api.string("Neutral base")?],
        &[(c"width", &size), (c"height", &size), (c"alpha", &no)],
    )?;
    base.set(c"generated_color", &value(json!([0.27, 0.31, 0.37, 1]))?)?;
    base.set(c"filepath_raw", &path("base.png")?)?;
    base.set(c"file_format", &api.string("PNG")?)?;
    base.method(c"save", &[])?;
    Ok(())
}

/// # Safety
/// The caller holds the GIL on Blender's main thread and passes CPython's
/// live library handle, a NUL-terminated UTF-8 path, and a writable error buffer.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_demo_v1(
    python: *mut c_void,
    folder: Name,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let api = unsafe { Api::load(python) }?;
        let folder = unsafe { CStr::from_ptr(folder) }.to_str()?;
        generate(&api, Path::new(folder))
    })();
    write_error(result, error, capacity)
}
