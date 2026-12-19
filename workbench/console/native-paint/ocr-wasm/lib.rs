//! Recognition only. A dedicated worker owns one instance and drops it
//! when its inspection closes. Input is a user-selected deskewed line.
use ocrs::{ImageSource, OcrEngine, OcrEngineParams};
use rten_imageproc::{Rect, RotatedRect};
use std::cell::RefCell;

#[derive(Default)]
struct Session {
    bytes: Vec<u8>,
    engine: Option<OcrEngine>,
}
thread_local! {static STATE: RefCell<Session>=RefCell::default();}

#[no_mangle]
pub extern "C" fn reserve(n: usize) -> *mut u8 {
    if n == 0 || n > 16 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    STATE.with_borrow_mut(|s| {
        s.bytes.resize(n, 0);
        s.bytes.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn initialize() -> bool {
    STATE.with_borrow_mut(|s| {
        s.engine = None;
        let Ok(model) = rten::Model::load(std::mem::take(&mut s.bytes)) else {
            return false;
        };
        s.engine = OcrEngine::new(OcrEngineParams {
            recognition_model: Some(model),
            allowed_chars: Some("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-".into()),
            ..Default::default()
        })
        .ok();
        s.engine.is_some()
    })
}

#[no_mangle]
pub extern "C" fn recognize(w: u32, h: u32) -> usize {
    STATE.with_borrow_mut(|s| {
        if w == 0 || h == 0 || w > 2048 || h > 512 || s.bytes.len() != (w * h) as usize {
            return 0;
        }
        let Some(engine) = &s.engine else { return 0 };
        let Ok(source) = ImageSource::from_bytes(&s.bytes, (w, h)) else {
            return 0;
        };
        let Ok(input) = engine.prepare_input(source) else {
            return 0;
        };
        let rect = RotatedRect::from_rect(Rect::from_tlhw(0., 0., h as f32, w as f32));
        let Ok(mut lines) = engine.recognize_text(&input, &[vec![rect]]) else {
            return 0;
        };
        let Some(Some(line)) = lines.pop() else {
            return 0;
        };
        let value = line.to_string();
        if value.len() > s.bytes.len() || value.len() > 48 {
            return 0;
        }
        s.bytes[..value.len()].copy_from_slice(value.as_bytes());
        value.len()
    })
}
