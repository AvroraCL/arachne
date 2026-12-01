//! Borrow CPython's API and own references while Blender holds the GIL.

use serde::{de::DeserializeOwned, Serialize};
use std::ffi::{c_char, c_int, c_long, c_void, CStr};
use std::mem::{ManuallyDrop, MaybeUninit};
use std::ptr::{null_mut, NonNull};

pub(crate) type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) type Py = *mut c_void;
pub(crate) type Name = *const c_char;

#[repr(C)]
pub(crate) struct Method {
    name: Name,
    function: unsafe extern "C" fn(Py, Py) -> Py,
    flags: c_int,
    doc: Name,
}

// Method definitions are immutable and their name pointers refer to static strings.
unsafe impl Sync for Method {}

impl Method {
    pub(crate) const fn new(
        name: &'static CStr,
        callback: unsafe extern "C" fn(Py, Py) -> Py,
        args: bool,
    ) -> Self {
        Self {
            name: name.as_ptr(),
            function: callback,
            flags: if args { 1 } else { 4 },
            doc: std::ptr::null(),
        }
    }
}

#[repr(C)]
struct PyBuffer {
    data: *mut c_void,
    owner: Py,
    len: isize,
    item_size: isize,
    read_only: c_int,
    dimensions: c_int,
    format: *mut c_char,
    shape: *mut isize,
    strides: *mut isize,
    suboffsets: *mut isize,
    internal: *mut c_void,
}

struct FloatBuffer<'py> {
    api: &'py Api,
    view: PyBuffer,
}

impl Drop for FloatBuffer<'_> {
    fn drop(&mut self) {
        unsafe { (self.api.release_buffer)(&mut self.view) };
    }
}

macro_rules! python_api {
    ($( $field:ident : $signature:ty = $symbol:literal ),+ $(,)?) => {
        pub(crate) struct Api { $( $field: $signature, )+ }

        impl Api {
            pub(crate) unsafe fn load(handle: *mut c_void) -> Result<Self> {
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
    define_callback: unsafe extern "C" fn(*const Method, Py, Py) -> Py = b"PyCFunction_NewEx",
    capsule_new: unsafe extern "C" fn(Py, Name, unsafe extern "C" fn(Py)) -> Py = b"PyCapsule_New",
    capsule_pointer: unsafe extern "C" fn(Py, Name) -> Py = b"PyCapsule_GetPointer",
    restore: unsafe extern "C" fn(Py, Py, Py) = b"PyErr_Restore",
    view_from_object: unsafe extern "C" fn(Py) -> Py = b"PyMemoryView_FromObject",
    get_buffer: unsafe extern "C" fn(Py, *mut PyBuffer, c_int) -> c_int = b"PyObject_GetBuffer",
    release_buffer: unsafe extern "C" fn(*mut PyBuffer) = b"PyBuffer_Release",
    matrix_multiply: unsafe extern "C" fn(Py, Py) -> Py = b"PyNumber_MatrixMultiply",
    integer: unsafe extern "C" fn(i64) -> Py = b"PyLong_FromLongLong",
    view_from_memory: unsafe extern "C" fn(*mut c_char, isize, c_int) -> Py = b"PyMemoryView_FromMemory",
    stringify: unsafe extern "C" fn(Py) -> Py = b"PyObject_Str",
    import: unsafe extern "C" fn(Name) -> Py = b"PyImport_ImportModule",
    boolean: unsafe extern "C" fn(c_long) -> Py = b"PyBool_FromLong",
    number: unsafe extern "C" fn(f64) -> Py = b"PyFloat_FromDouble",
    signed: unsafe extern "C" fn(Py) -> i64 = b"PyLong_AsLongLong",
    index: unsafe extern "C" fn(Py, isize) -> Py = b"PySequence_GetItem",
    float: unsafe extern "C" fn(Py) -> f64 = b"PyFloat_AsDouble",
    unsigned: unsafe extern "C" fn(Py) -> u64 = b"PyLong_AsUnsignedLongLong",
    length: unsafe extern "C" fn(Py) -> isize = b"PyObject_Size",
    unicode: unsafe extern "C" fn(Name, isize) -> Py = b"PyUnicode_FromStringAndSize",
    getattr: unsafe extern "C" fn(Py, Name) -> Py = b"PyObject_GetAttrString",
    setattr: unsafe extern "C" fn(Py, Name, Py) -> c_int = b"PyObject_SetAttrString",
    getitem: unsafe extern "C" fn(Py, Py) -> Py = b"PyObject_GetItem",
    setitem: unsafe extern "C" fn(Py, Py, Py) -> c_int = b"PyObject_SetItem",
    call: unsafe extern "C" fn(Py, Py, Py) -> Py = b"PyObject_Call",
    tuple: unsafe extern "C" fn(isize) -> Py = b"PyTuple_New",
    tuple_item: unsafe extern "C" fn(Py, isize, Py) -> c_int = b"PyTuple_SetItem",
    dictionary: unsafe extern "C" fn() -> Py = b"PyDict_New",
    dictionary_item: unsafe extern "C" fn(Py, Name, Py) -> c_int = b"PyDict_SetItemString",
    incref: unsafe extern "C" fn(Py) = b"Py_IncRef",
    decref: unsafe extern "C" fn(Py) = b"Py_DecRef",
    utf8: unsafe extern "C" fn(Py, *mut isize) -> Name = b"PyUnicode_AsUTF8AndSize",
    truth: unsafe extern "C" fn(Py) -> c_int = b"PyObject_IsTrue",
    contains: unsafe extern "C" fn(Py, Py) -> c_int = b"PySequence_Contains",
    hasattr: unsafe extern "C" fn(Py, Name) -> c_int = b"PyObject_HasAttrString",
    iter: unsafe extern "C" fn(Py) -> Py = b"PyObject_GetIter",
    next: unsafe extern "C" fn(Py) -> Py = b"PyIter_Next",
    pending: unsafe extern "C" fn() -> Py = b"PyErr_Occurred",
    matches: unsafe extern "C" fn(Py) -> c_int = b"PyErr_ExceptionMatches",
    fetch: unsafe extern "C" fn(*mut Py, *mut Py, *mut Py) = b"PyErr_Fetch",
    normalize: unsafe extern "C" fn(*mut Py, *mut Py, *mut Py) = b"PyErr_NormalizeException",
    clear: unsafe extern "C" fn() = b"PyErr_Clear",
}

const BLENDER_ERROR: &str = "Blender 无法读写场景数据";

impl Api {
    pub(crate) fn own(&self, pointer: Py) -> Result<Object<'_>> {
        let pointer = NonNull::new(pointer).ok_or(BLENDER_ERROR)?;
        Ok(Object { api: self, pointer })
    }

    pub(crate) fn callback(
        &self,
        method: &'static Method,
        state: &Object<'_>,
    ) -> Result<Object<'_>> {
        self.own(unsafe { (self.define_callback)(method, state.raw(), null_mut()) })
    }

    /// The caller provides a live pointer and a destructor that releases it.
    pub(crate) unsafe fn capsule(
        &self,
        pointer: Py,
        name: &'static CStr,
        drop: unsafe extern "C" fn(Py),
    ) -> Result<Object<'_>> {
        self.own(unsafe { (self.capsule_new)(pointer, name.as_ptr(), drop) })
    }

    pub(crate) fn capsule_pointer(&self, capsule: Py, name: &CStr) -> Result<NonNull<c_void>> {
        NonNull::new(unsafe { (self.capsule_pointer)(capsule, name.as_ptr()) })
            .ok_or_else(|| BLENDER_ERROR.into())
    }

    pub(crate) fn import(&self, name: &CStr) -> Result<Object<'_>> {
        self.own(unsafe { (self.import)(name.as_ptr()) })
    }

    pub(crate) fn string(&self, value: &str) -> Result<Object<'_>> {
        self.own(unsafe { (self.unicode)(value.as_ptr().cast(), value.len() as isize) })
    }

    pub(crate) fn boolean(&self, value: bool) -> Result<Object<'_>> {
        self.own(unsafe { (self.boolean)(value.into()) })
    }

    pub(crate) fn number(&self, value: f64) -> Result<Object<'_>> {
        self.own(unsafe { (self.number)(value) })
    }

    pub(crate) fn integer(&self, value: i64) -> Result<Object<'_>> {
        self.own(unsafe { (self.integer)(value) })
    }

    fn tuple(&self, args: &[&Object<'_>]) -> Result<Object<'_>> {
        let tuple = self.own(unsafe { (self.tuple)(args.len() as isize) })?;
        for (index, value) in args.iter().enumerate() {
            // PyTuple_SetItem takes ownership of this extra reference.
            unsafe { (self.incref)(value.raw()) };
            check(unsafe { (self.tuple_item)(tuple.raw(), index as isize, value.raw()) })?;
        }
        Ok(tuple)
    }

    pub(crate) fn point(&self, [x, y, z]: [f32; 3]) -> Result<Object<'_>> {
        self.tuple(&[
            &self.number(x.into())?,
            &self.number(y.into())?,
            &self.number(z.into())?,
        ])
    }

    pub(crate) fn json(&self) -> Result<Json<'_>> {
        let json = self.import(c"json")?;
        Ok(Json {
            api: self,
            loads: json.attr(c"loads")?,
            dumps: json.attr(c"dumps")?,
        })
    }

    /// The caller lends a live object reference from this interpreter.
    pub(crate) unsafe fn borrow(&self, pointer: Py) -> Result<Object<'_>> {
        let value = self.own(pointer)?;
        unsafe { (self.incref)(pointer) };
        Ok(value)
    }

    pub(crate) fn error_pending(&self) -> bool {
        !unsafe { (self.pending)() }.is_null()
    }

    fn fetch_error(&self) -> [Option<Object<'_>>; 3] {
        let [mut kind, mut detail, mut trace] = [null_mut(); 3];
        unsafe { (self.fetch)(&mut kind, &mut detail, &mut trace) };
        [kind, detail, trace].map(|pointer| self.own(pointer).ok())
    }

    pub(crate) fn take_error_message(&self, class: &Object<'_>) -> Result<Option<String>> {
        if !self.error_pending() || unsafe { (self.matches)(class.raw()) } == 0 {
            return Ok(None);
        }
        self.error_message()
    }

    pub(crate) fn error_message(&self) -> Result<Option<String>> {
        if !self.error_pending() {
            return Ok(None);
        }
        let [mut kind, mut detail, mut trace] = self
            .fetch_error()
            .map(|object| object.map_or(null_mut(), Object::into_raw));
        unsafe { (self.normalize)(&mut kind, &mut detail, &mut trace) };
        let _kind = self.own(kind).ok();
        let _trace = self.own(trace).ok();
        let detail = self.own(detail)?;
        Ok(Some(detail.stringify()?.text()?.to_owned()))
    }

    pub(crate) fn discard_error(&self, allowed: &[Object<'_>]) -> bool {
        if self.error_pending()
            && allowed
                .iter()
                .any(|kind| unsafe { (self.matches)(kind.raw()) } != 0)
        {
            unsafe { (self.clear)() };
            true
        } else {
            false
        }
    }
}

pub(crate) struct Json<'py> {
    api: &'py Api,
    loads: Object<'py>,
    dumps: Object<'py>,
}

impl<'py> Json<'py> {
    pub(crate) fn encode(&self, value: &impl Serialize) -> Result<Object<'py>> {
        let text = self.api.string(&serde_json::to_string(value)?)?;
        self.loads.call(&[&text], &[])
    }

    pub(crate) fn decode<T: DeserializeOwned>(&self, value: &Object<'py>) -> Result<T> {
        let text = self.dumps.call(&[value], &[])?;
        Ok(serde_json::from_str(text.text()?)?)
    }
}

pub(crate) struct Object<'py> {
    api: &'py Api,
    pointer: NonNull<c_void>,
}

impl Drop for Object<'_> {
    fn drop(&mut self) {
        unsafe { (self.api.decref)(self.pointer.as_ptr()) };
    }
}

impl<'py> Object<'py> {
    pub(crate) fn raw(&self) -> Py {
        self.pointer.as_ptr()
    }

    pub(crate) fn into_raw(self) -> Py {
        ManuallyDrop::new(self).raw()
    }

    pub(crate) fn stringify(&self) -> Result<Self> {
        self.api.own(unsafe { (self.api.stringify)(self.raw()) })
    }

    pub(crate) fn with_context<T>(
        &self,
        none: &Self,
        apply: impl FnOnce() -> Result<T>,
    ) -> Result<T> {
        let exit = self.attr(c"__exit__")?;
        self.method(c"__enter__", &[])?;
        let result = apply();
        let error = self.api.fetch_error();
        exit.call(
            &error.each_ref().map(|entry| entry.as_ref().unwrap_or(none)),
            &[],
        )?;
        if error[0].is_some() {
            let [kind, detail, trace] =
                error.map(|object| object.map_or(null_mut(), Object::into_raw));
            // The Blender context manager restores context and returns None.
            unsafe { (self.api.restore)(kind, detail, trace) };
        }
        result
    }

    pub(crate) fn attr(&self, name: &CStr) -> Result<Self> {
        self.api
            .own(unsafe { (self.api.getattr)(self.raw(), name.as_ptr()) })
    }

    pub(crate) fn set(&self, name: &CStr, value: &Self) -> Result<()> {
        check(unsafe { (self.api.setattr)(self.raw(), name.as_ptr(), value.raw()) })
    }

    pub(crate) fn item(&self, index: &Self) -> Result<Self> {
        self.api
            .own(unsafe { (self.api.getitem)(self.raw(), index.raw()) })
    }

    pub(crate) fn index(&self, index: usize) -> Result<Self> {
        self.api
            .own(unsafe { (self.api.index)(self.raw(), index as isize) })
    }

    pub(crate) fn matrix_multiply(&self, right: &Self) -> Result<Self> {
        self.api
            .own(unsafe { (self.api.matrix_multiply)(self.raw(), right.raw()) })
    }

    pub(crate) fn memoryview(&self) -> Result<Self> {
        self.api
            .own(unsafe { (self.api.view_from_object)(self.raw()) })
    }

    pub(crate) fn borrow_pixels<T>(
        &self,
        count: usize,
        inspect: impl FnOnce(&[f32]) -> T,
    ) -> Result<T> {
        const PYBUF_ND_AND_FORMAT: c_int = 0x0c;
        let mut view = MaybeUninit::uninit();
        check(unsafe {
            (self.api.get_buffer)(self.raw(), view.as_mut_ptr(), PYBUF_ND_AND_FORMAT)
        })?;
        let buffer = FloatBuffer {
            api: self.api,
            view: unsafe { view.assume_init() },
        };
        let view = &buffer.view;
        let pixels = view.data.cast::<f32>();
        let bytes = count
            .checked_mul(size_of::<f32>())
            .and_then(|size| isize::try_from(size).ok());
        if pixels.is_null()
            || !pixels.is_aligned()
            || bytes != Some(view.len)
            || view.item_size != size_of::<f32>() as isize
            || view.format.is_null()
            || unsafe { CStr::from_ptr(view.format) } != c"f"
        {
            return Err("Cycles 帧像素缓冲区格式无效".into());
        }
        // The exported buffer pins its storage. Only pure Rust may borrow it,
        // with the GIL still held and before calling back into Blender.
        let pixels = unsafe { std::slice::from_raw_parts(pixels, count) };
        Ok(inspect(pixels))
    }

    pub(crate) fn set_item(&self, index: &Self, value: &Self) -> Result<()> {
        check(unsafe { (self.api.setitem)(self.raw(), index.raw(), value.raw()) })
    }

    pub(crate) fn share(&self) -> Self {
        unsafe { (self.api.incref)(self.raw()) };
        Self {
            api: self.api,
            pointer: self.pointer,
        }
    }

    pub(crate) fn call(&self, args: &[&Self], kwargs: &[(&CStr, &Self)]) -> Result<Self> {
        let api = self.api;
        let tuple = api.tuple(args)?;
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

    pub(crate) fn method(&self, name: &CStr, args: &[&Self]) -> Result<Self> {
        self.attr(name)?.call(args, &[])
    }

    pub(crate) fn text(&self) -> Result<&str> {
        let mut size = 0;
        let raw = unsafe { (self.api.utf8)(self.raw(), &mut size) };
        if raw.is_null() {
            return Err(BLENDER_ERROR.into());
        }
        let bytes = unsafe { std::slice::from_raw_parts(raw.cast(), size as usize) };
        Ok(std::str::from_utf8(bytes)?)
    }

    pub(crate) fn float(&self) -> Result<f64> {
        let number = unsafe { (self.api.float)(self.raw()) };
        if number == -1.0 && self.api.error_pending() {
            return Err(BLENDER_ERROR.into());
        }
        Ok(number)
    }

    pub(crate) fn signed(&self) -> Result<i64> {
        let number = unsafe { (self.api.signed)(self.raw()) };
        if number == -1 && self.api.error_pending() {
            return Err(BLENDER_ERROR.into());
        }
        Ok(number)
    }

    pub(crate) fn unsigned(&self) -> Result<u64> {
        let number = unsafe { (self.api.unsigned)(self.raw()) };
        if number == u64::MAX && self.api.error_pending() {
            return Err(BLENDER_ERROR.into());
        }
        Ok(number)
    }

    pub(crate) fn len(&self) -> Result<usize> {
        let size = unsafe { (self.api.length)(self.raw()) };
        usize::try_from(size).map_err(|_| BLENDER_ERROR.into())
    }

    pub(crate) fn pointer(&self) -> Result<u64> {
        self.method(c"as_pointer", &[])?.unsigned()
    }

    pub(crate) fn truth(&self) -> Result<bool> {
        flag(unsafe { (self.api.truth)(self.raw()) })
    }

    pub(crate) fn contains(&self, value: &Self) -> Result<bool> {
        flag(unsafe { (self.api.contains)(self.raw(), value.raw()) })
    }

    pub(crate) fn has_attr(&self, name: &CStr) -> bool {
        unsafe { (self.api.hasattr)(self.raw(), name.as_ptr()) != 0 }
    }

    pub(crate) fn read_floats(&self, property: &str, buffer: &mut [f32]) -> Result<()> {
        self.transfer_array(c"foreach_get", property, "f", buffer)
    }

    pub(crate) fn read_indices(&self, property: &str, buffer: &mut [u32]) -> Result<()> {
        self.transfer_array(c"foreach_get", property, "I", buffer)
    }

    pub(crate) fn write_floats(&self, property: &str, buffer: &mut [f32]) -> Result<()> {
        self.transfer_array(c"foreach_set", property, "f", buffer)
    }

    // Blender's built-in foreach_get and foreach_set borrow the buffer during
    // the call. The views die before the enclosing Rust borrow ends.
    fn transfer_array<T>(
        &self,
        method: &CStr,
        property: &str,
        format: &str,
        buffer: &mut [T],
    ) -> Result<()> {
        if buffer.is_empty() {
            return Ok(());
        }
        const PYBUF_WRITE: c_int = 0x200;
        let bytes = isize::try_from(size_of_val(buffer))?;
        let view = self.api.own(unsafe {
            (self.api.view_from_memory)(buffer.as_mut_ptr().cast(), bytes, PYBUF_WRITE)
        })?;
        let array = view.method(c"cast", &[&self.api.string(format)?])?;
        self.method(method, &[&self.api.string(property)?, &array])?;
        Ok(())
    }

    pub(crate) fn items(&self) -> Result<Vec<Self>> {
        let iterator = self.api.own(unsafe { (self.api.iter)(self.raw()) })?;
        let mut values = Vec::new();
        loop {
            let item = unsafe { (self.api.next)(iterator.raw()) };
            if item.is_null() && !self.api.error_pending() {
                return Ok(values);
            }
            values.push(self.api.own(item)?);
        }
    }
}

fn flag(status: c_int) -> Result<bool> {
    if status < 0 {
        Err(BLENDER_ERROR.into())
    } else {
        Ok(status != 0)
    }
}

fn check(status: c_int) -> Result<()> {
    if status == 0 {
        Ok(())
    } else {
        Err(BLENDER_ERROR.into())
    }
}
