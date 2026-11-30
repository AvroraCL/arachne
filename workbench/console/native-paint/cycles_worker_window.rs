//! Keep the disposable Cycles viewport host out of the way of the workbench.

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{c_char, c_void};
    use std::mem::transmute;

    type Object = *mut c_void;
    type Selector = *mut c_void;
    #[cfg(target_arch = "aarch64")]
    type ObjcBool = bool;
    #[cfg(not(target_arch = "aarch64"))]
    type ObjcBool = i8;
    #[cfg(target_arch = "aarch64")]
    const YES: ObjcBool = true;
    #[cfg(not(target_arch = "aarch64"))]
    const YES: ObjcBool = 1;
    const ACCESSORY: isize = 1; // NSApplicationActivationPolicyAccessory

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> Object;
        fn sel_registerName(name: *const c_char) -> Selector;
        fn objc_msgSend();
    }

    pub(super) fn hide() -> bool {
        // Blender's timer calls this on the AppKit main thread. Each cast
        // matches the declared signature of the selector passed to it.
        unsafe {
            let address = objc_msgSend as *const ();
            let object: unsafe extern "C" fn(Object, Selector) -> Object = transmute(address);
            let set_policy: unsafe extern "C" fn(Object, Selector, isize) -> ObjcBool =
                transmute(address);
            let count: unsafe extern "C" fn(Object, Selector) -> usize = transmute(address);
            let object_at: unsafe extern "C" fn(Object, Selector, usize) -> Object =
                transmute(address);
            let set_flag: unsafe extern "C" fn(Object, Selector, ObjcBool) = transmute(address);
            let set_alpha: unsafe extern "C" fn(Object, Selector, f64) = transmute(address);

            let class = objc_getClass(c"NSApplication".as_ptr());
            if class.is_null() {
                return false;
            }
            let app = object(class, sel_registerName(c"sharedApplication".as_ptr()));
            if app.is_null() {
                return false;
            }
            set_policy(
                app,
                sel_registerName(c"setActivationPolicy:".as_ptr()),
                ACCESSORY,
            );
            let windows = object(app, sel_registerName(c"windows".as_ptr()));
            if windows.is_null() {
                return false;
            }
            let count = count(windows, sel_registerName(c"count".as_ptr()));
            let object_at_index = sel_registerName(c"objectAtIndex:".as_ptr());
            let ignore_mouse = sel_registerName(c"setIgnoresMouseEvents:".as_ptr());
            let alpha_value = sel_registerName(c"setAlphaValue:".as_ptr());
            for index in 0..count {
                let window = object_at(windows, object_at_index, index);
                set_flag(window, ignore_mouse, YES);
                set_alpha(window, alpha_value, 0.0);
            }
            count != 0
        }
    }
}

/// Hide the windows owned by the current Blender worker on its main thread.
#[no_mangle]
pub extern "C" fn arachne_cycles_hide_worker_windows_v1() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::hide()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}
