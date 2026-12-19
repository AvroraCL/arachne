//! Stream raw ZIP deflate and CRC32 through the existing DDS worker.
//! Only one band of external input and one compressed chunk are retained.
use flate2::{write::DeflateEncoder, Compression, Decompress, FlushDecompress, Status};
use std::{cell::RefCell, io::Write};
use zlib_rs::crc32::crc32;

const BAND: usize = 256 * 1024;
enum Stream {
    Pack(DeflateEncoder<Vec<u8>>),
    Check {
        reader: Decompress,
        expected: u32,
        done: bool,
    },
}
#[derive(Default)]
struct Codec {
    stream: Option<Stream>,
    sum: u32,
    output: Vec<u8>,
}
thread_local! {
    static CODEC:RefCell<Codec>=RefCell::default();
    static INPUT:RefCell<Vec<u8>>=RefCell::new(vec![0;BAND]);
}

#[no_mangle]
pub extern "C" fn zip_input() -> *mut u8 {
    INPUT.with_borrow_mut(|v| v.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn zip_start(check: bool, size: u32) {
    let stream = if check {
        Stream::Check {
            reader: Decompress::new(false),
            expected: size,
            done: false,
        }
    } else {
        Stream::Pack(DeflateEncoder::new(Vec::new(), Compression::new(7)))
    };
    CODEC.with_borrow_mut(|c| {
        *c = Codec {
            stream: Some(stream),
            ..Codec::default()
        }
    });
}

impl Codec {
    fn push(&mut self, mut bytes: &[u8], last: bool) -> Option<()> {
        match self.stream.as_mut()? {
            Stream::Pack(encoder) => {
                self.sum = crc32(self.sum, bytes);
                encoder.get_mut().clear();
                encoder.write_all(bytes).ok()?;
                if last {
                    encoder.try_finish().ok()?;
                }
                std::mem::swap(&mut self.output, encoder.get_mut());
            }
            Stream::Check {
                reader,
                expected,
                done,
            } => {
                if *done {
                    return None;
                }
                self.output.resize(BAND, 0);
                loop {
                    let (start, prev) = (reader.total_in(), reader.total_out());
                    let status = reader
                        .decompress(bytes, &mut self.output, FlushDecompress::None)
                        .ok()?;
                    let consumed = (reader.total_in() - start) as usize;
                    let produced = (reader.total_out() - prev) as usize;
                    if reader.total_out() > u64::from(*expected) {
                        return None;
                    }
                    self.sum = crc32(self.sum, &self.output[..produced]);
                    bytes = &bytes[consumed..];
                    if status == Status::StreamEnd {
                        *done = true;
                        return (last
                            && bytes.is_empty()
                            && reader.total_out() == u64::from(*expected))
                        .then_some(());
                    }
                    if bytes.is_empty() && !last {
                        break;
                    }
                    if consumed == 0 && produced == 0 {
                        return None;
                    }
                }
            }
        }
        Some(())
    }
}

/// # Safety
/// Source is the live DDS plane or zip_input scratch, disjoint from CODEC.
#[no_mangle]
pub unsafe extern "C" fn zip_push(ptr: *const u8, len: usize, last: bool) -> bool {
    if len > BAND {
        return false;
    }
    let input = unsafe { std::slice::from_raw_parts(ptr, len) };
    CODEC.with_borrow_mut(|c| c.push(input, last).is_some())
}
#[no_mangle]
pub extern "C" fn zip_output() -> u64 {
    CODEC.with_borrow(|c| ((c.output.len() as u64) << 32) | c.output.as_ptr() as u64)
}
#[no_mangle]
pub extern "C" fn zip_close() -> u32 {
    CODEC.take().sum
}
/// # Safety
/// Source is valid for len bytes for the duration of this call.
#[no_mangle]
pub unsafe extern "C" fn zip_crc(start: u32, ptr: *const u8, len: usize) -> u32 {
    crc32(start, unsafe { std::slice::from_raw_parts(ptr, len) })
}
