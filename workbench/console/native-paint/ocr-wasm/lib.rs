//! Recognition only. A dedicated worker owns one instance and drops it
//! when its inspection closes. Input is a user-selected deskewed line.
mod fragment;
use ocrs::{ImageSource, OcrEngine, OcrEngineParams};
use rten_imageproc::{Rect, RotatedRect};
use std::cell::RefCell;

#[derive(Default)]
struct Session {
    bytes: Vec<u8>,
    engine: Option<OcrEngine>,
    inferred: u8,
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

// A retry changes only blank margins. Never invent or remove ink.
fn repad(data: &[u8], w: usize, h: usize, margin: usize) -> Option<(Vec<u8>, usize, usize)> {
    let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
    for (i, &v) in data.iter().enumerate() {
        if v >= 128 {
            continue;
        }
        let (x, y) = (i % w, i / w);
        l = l.min(x);
        t = t.min(y);
        r = r.max(x + 1);
        b = b.max(y + 1);
    }
    if l >= r || t >= b {
        return None;
    }
    let (width, height) = (r - l + 2 * margin, b - t + 2 * margin);
    if width > 2048 || height > 512 {
        return None;
    }
    let mut out = vec![data[0]; width * height];
    for y in t..b {
        let start = (y - t + margin) * width + margin;
        out[start..start + r - l].copy_from_slice(&data[y * w + l..y * w + r]);
    }
    Some((out, width, height))
}

#[no_mangle]
pub extern "C" fn inferred_leading() -> u8 {
    STATE.with_borrow(|s| s.inferred)
}

#[no_mangle]
pub extern "C" fn recognize(w: u32, h: u32, margin: u32) -> usize {
    STATE.with_borrow_mut(|s| {
        s.inferred = 0;
        if w == 0 || h == 0 || w > 2048 || h > 512 || s.bytes.len() != (w * h) as usize {
            return 0;
        }
        let Some(engine) = &s.engine else { return 0 };
        let retry;
        let (data, w, h) = match margin {
            0 => (&s.bytes[..], w, h),
            6 | 12 => {
                let Some((buf, width, height)) =
                    repad(&s.bytes, w as usize, h as usize, margin as usize)
                else {
                    return 0;
                };
                retry = buf;
                (&retry[..], width as u32, height as u32)
            }
            _ => return 0,
        };
        let Ok(source) = ImageSource::from_bytes(data, (w, h)) else {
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
        if margin == 0 {
            s.inferred = fragment::leading(data, w as usize, h as usize, &value).unwrap_or(0);
        }
        s.bytes[..value.len()].copy_from_slice(value.as_bytes());
        value.len()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn padding_keeps_ink_and_bounds() {
        let mut ink = vec![240; 128];
        assert!(repad(&ink, 16, 8, 6).is_none());
        ink[17] = 24;
        ink[19] = 48;
        let (p, w, h) = repad(&ink, 16, 8, 6).unwrap();
        assert_eq!((w, h), (15, 13));
        assert_eq!(&p[96..99], &[24, 240, 48]);
        assert_eq!(p.iter().filter(|v| **v < 128).count(), 2);
    }
}
