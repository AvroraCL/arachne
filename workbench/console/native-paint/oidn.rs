//! OIDN 2.x is optional, loaded only in the isolated per-render input process.
use libloading::Library;
use std::{
    ffi::{c_char, c_void, CStr},
    path::PathBuf,
    ptr,
};
type Handle = *mut c_void;
type Release = unsafe extern "C" fn(Handle);
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct Object(Handle, Release);
impl Drop for Object {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { (self.1)(self.0) };
        }
    }
}

pub fn library_path() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("ARACHNE_OIDN_LIBRARY") {
        let path = PathBuf::from(path);
        if path.is_absolute() {
            return Ok(path);
        }
        return Err("OIDN 需要绝对路径".into());
    }
    let name = if cfg!(windows) {
        "oidn/bin/OpenImageDenoise.dll"
    } else if cfg!(target_os = "macos") {
        "oidn/lib/libOpenImageDenoise.dylib"
    } else {
        "oidn/lib/libOpenImageDenoise.so"
    };
    Ok(std::env::current_exe()?.with_file_name(name))
}

pub fn denoise<T>(
    pixels: &mut [u8],
    width: usize,
    height: usize,
    cpu: bool,
    consume: impl FnOnce(&[u8]) -> T,
) -> Result<T> {
    if !(1..=8192).contains(&width)
        || !(1..=8192).contains(&height)
        || pixels.len() != width * height * 16
    {
        return Err("降噪图像尺寸无效".into());
    }
    // SAFETY: signatures follow oidn.h. All objects drop before the library.
    // Both storage paths outlive synchronous execution and consume(). FLOAT3
    // with a 16-byte pixel stride excludes alpha from the in-place filter.
    unsafe {
        let lib = Library::new(library_path()?)?;
        macro_rules! api {
            ($name:ident, $ty:ty) => {
                *lib.get::<$ty>(stringify!($name).as_bytes())?
            };
        }
        let error = api!(
            oidnGetDeviceError,
            unsafe extern "C" fn(Handle, *mut *const c_char) -> i32
        );
        let check = |device: Handle| -> Result<()> {
            let mut message = ptr::null();
            if error(device, &mut message) != 0 {
                return Err(if message.is_null() {
                    "OIDN 执行失败".into()
                } else {
                    CStr::from_ptr(message)
                        .to_string_lossy()
                        .into_owned()
                        .into()
                });
            }
            Ok(())
        };
        let release_device = api!(oidnReleaseDevice, Release);
        let device = Object(
            api!(oidnNewDevice, unsafe extern "C" fn(i32) -> Handle)(i32::from(cpu)),
            release_device,
        );
        check(ptr::null_mut())?;
        if device.0.is_null() {
            return Err("OIDN 设备不可用".into());
        }
        api!(oidnCommitDevice, unsafe extern "C" fn(Handle))(device.0);
        check(device.0)?;
        let release_buffer = api!(oidnReleaseBuffer, Release);
        // On a GPU attempt retain the original for CPU recovery. OIDN's
        // default buffer is managed or pinned host memory, so we can send
        // its result directly without a full-frame oidnReadBuffer copy.
        let shared = cpu
            && pixels.as_ptr().align_offset(4) == 0
            && lib
                .get::<unsafe extern "C" fn(Handle, *const c_char) -> bool>(b"oidnGetDeviceBool")
                .is_ok_and(|get| get(device.0, c"systemMemorySupported".as_ptr()));
        check(device.0)?;
        let shared_buffer = if shared {
            let create = api!(
                oidnNewSharedBuffer,
                unsafe extern "C" fn(Handle, *mut u8, usize) -> Handle
            );
            let candidate = Object(
                create(device.0, pixels.as_mut_ptr(), pixels.len()),
                release_buffer,
            );
            (check(device.0).is_ok() && !candidate.0.is_null()).then_some(candidate)
        } else {
            None
        };
        let shared = shared_buffer.is_some();
        let buffer = if let Some(buffer) = shared_buffer {
            buffer
        } else {
            let owned = Object(
                api!(oidnNewBuffer, unsafe extern "C" fn(Handle, usize) -> Handle)(
                    device.0,
                    pixels.len(),
                ),
                release_buffer,
            );
            check(device.0)?;
            if owned.0.is_null() {
                return Err("OIDN 显存不足".into());
            }
            api!(
                oidnWriteBuffer,
                unsafe extern "C" fn(Handle, usize, usize, *const u8)
            )(owned.0, 0, pixels.len(), pixels.as_ptr());
            check(device.0)?;
            owned
        };
        let release_filter = api!(oidnReleaseFilter, Release);
        let filter = Object(
            api!(
                oidnNewFilter,
                unsafe extern "C" fn(Handle, *const c_char) -> Handle
            )(device.0, c"RT".as_ptr()),
            release_filter,
        );
        check(device.0)?;
        if filter.0.is_null() {
            return Err("OIDN 滤镜不可用".into());
        }
        let set = api!(
            oidnSetFilterImage,
            unsafe extern "C" fn(
                Handle,
                *const c_char,
                Handle,
                i32,
                usize,
                usize,
                usize,
                usize,
                usize,
            )
        );
        for name in [c"color", c"output"] {
            set(
                filter.0,
                name.as_ptr(),
                buffer.0,
                3,
                width,
                height,
                0,
                16,
                width * 16,
            );
        }
        api!(
            oidnSetFilterBool,
            unsafe extern "C" fn(Handle, *const c_char, bool)
        )(filter.0, c"hdr".as_ptr(), true);
        api!(oidnCommitFilter, unsafe extern "C" fn(Handle))(filter.0);
        check(device.0)?;
        api!(oidnExecuteFilter, unsafe extern "C" fn(Handle))(filter.0);
        check(device.0)?;
        drop(filter);
        if shared {
            drop(buffer);
            return Ok(consume(pixels));
        }
        let data = api!(oidnGetBufferData, unsafe extern "C" fn(Handle) -> *const u8)(buffer.0);
        check(device.0)?;
        if data.is_null() {
            return Err("OIDN 无法读取结果".into());
        }
        // The source write initialized all bytes (including alpha), and the
        // host-visible buffer cannot be released before the callback returns.
        Ok(consume(std::slice::from_raw_parts(data, pixels.len())))
    }
}
