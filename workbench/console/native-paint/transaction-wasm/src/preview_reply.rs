//! Consume preview frames while the host retains ownership of pixel buffers.

use crate::live_frame::{parse, HEADER_BYTES, MAX_BODY};

#[link(wasm_import_module = "preview")]
extern "C" {
    fn copy_header(destination: *mut u8, start: usize, count: usize);
}

struct Frame {
    id: u64,
    kind: u32,
    length: usize,
    received: usize,
}

#[repr(C)]
#[derive(Default)]
pub struct Transfer {
    id: f64,
    kind: u32,
    chunk_start: u32,
    body_start: u32,
    body_length: u32,
    count: u32,
}

pub struct Decoder {
    header: [u8; HEADER_BYTES],
    header_bytes: usize,
    frame: Option<Frame>,
    strict: bool,
    expected: Option<u64>,
    transfer: Transfer,
}

impl Decoder {
    fn advance(&mut self, mut start: usize, end: usize) -> i32 {
        if self.frame.is_none() {
            let count = (HEADER_BYTES - self.header_bytes).min(end - start);
            let target = &mut self.header[self.header_bytes..self.header_bytes + count];
            // The host copies exactly the readable header bytes from this pipe chunk.
            unsafe { copy_header(target.as_mut_ptr(), start, count) };
            start += count;
            self.header_bytes += count;
            if self.header_bytes < HEADER_BYTES {
                return 0;
            }
            let Some((id, kind, length)) = parse(&self.header) else {
                return -1;
            };
            if self.strict && self.expected != Some(id) {
                return -2;
            }
            self.frame = Some(Frame {
                id,
                kind,
                length,
                received: 0,
            });
        }
        let frame = self.frame.as_mut().unwrap();
        let count = (frame.length - frame.received).min(end - start);
        self.transfer = Transfer {
            id: frame.id as f64,
            kind: frame.kind,
            chunk_start: start as u32,
            body_start: frame.received as u32,
            body_length: frame.length as u32,
            count: count as u32,
        };
        frame.received += count;
        if frame.received < frame.length {
            return 1;
        }
        self.frame = None;
        self.header_bytes = 0;
        self.expected = None;
        2
    }
}

#[no_mangle]
pub extern "C" fn preview_reply_limit() -> usize {
    MAX_BODY
}

#[no_mangle]
pub extern "C" fn preview_reply_create(strict: bool) -> *mut Decoder {
    Box::into_raw(Box::new(Decoder {
        header: [0; HEADER_BYTES],
        header_bytes: 0,
        frame: None,
        strict,
        expected: None,
        transfer: Transfer::default(),
    }))
}

/// # Safety
/// The pointer comes from preview_reply_create and is dropped only once.
#[no_mangle]
pub unsafe extern "C" fn preview_reply_drop(decoder: *mut Decoder) {
    drop(unsafe { Box::from_raw(decoder) });
}

#[no_mangle]
pub extern "C" fn preview_reply_expect(decoder: &mut Decoder, id: f64) -> bool {
    if decoder.expected.is_some()
        || !(0.0..=9_007_199_254_740_991.0).contains(&id)
        || id.fract() != 0.0
    {
        return false;
    }
    decoder.expected = Some(id as u64);
    true
}

#[no_mangle]
pub extern "C" fn preview_reply_transfer(decoder: &Decoder) -> *const Transfer {
    &decoder.transfer
}

#[no_mangle]
pub extern "C" fn preview_reply_advance(decoder: &mut Decoder, start: usize, end: usize) -> i32 {
    decoder.advance(start, end)
}
