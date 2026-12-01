//! Decode owned tool output and append it to the job's persisted log.
use crate::{
    output,
    transaction::{append, Failure},
};
use std::{borrow::Cow, mem, slice::from_raw_parts, str};

pub(crate) const LOG: &str = "run.log";
const BUILD_LOG: &str = "build.log";

enum Mode {
    Log,
    Lines,
    Model,
}

#[derive(Default)]
struct Utf8 {
    tail: Vec<u8>,
}

impl Utf8 {
    fn decode<'a>(&mut self, bytes: &'a [u8]) -> Cow<'a, str> {
        if self.tail.is_empty() {
            if let Ok(text) = str::from_utf8(bytes) {
                return Cow::Borrowed(text);
            }
        }
        let bytes = if self.tail.is_empty() {
            Cow::Borrowed(bytes)
        } else {
            self.tail.extend_from_slice(bytes);
            Cow::Owned(mem::take(&mut self.tail))
        };
        let mut input = bytes.as_ref();
        let mut text = String::with_capacity(input.len());
        loop {
            match str::from_utf8(input) {
                Ok(rest) => {
                    text.push_str(rest);
                    break;
                }
                Err(invalid) => {
                    let split = invalid.valid_up_to();
                    text.push_str(str::from_utf8(&input[..split]).unwrap());
                    let remainder = &input[split..];
                    if let Some(length) = invalid.error_len() {
                        text.push(char::REPLACEMENT_CHARACTER);
                        input = &remainder[length..];
                    } else {
                        self.tail.extend_from_slice(remainder);
                        break;
                    }
                }
            }
        }
        Cow::Owned(text)
    }

    fn end(&mut self) -> &'static str {
        if self.tail.is_empty() {
            ""
        } else {
            self.tail.clear();
            "\u{fffd}"
        }
    }
}

pub struct JobOutput {
    stdout: Utf8,
    stderr: Utf8,
    mode: Mode,
    pending: String,
    pending_units: usize,
}

impl JobOutput {
    fn push_line(&self, line: String, lines: &mut Vec<String>) {
        if matches!(self.mode, Mode::Model) {
            let Some(payload) = line.strip_prefix("ARACHNE_MODEL_STAGE ") else {
                return;
            };
            if let Ok(stage) = serde_json::from_str::<ModelStage>(payload) {
                lines.push(stage.stage);
            }
        } else {
            lines.push(line);
        }
    }

    fn lines(&mut self, text: &str, lines: &mut Vec<String>) {
        if matches!(self.mode, Mode::Log) {
            return;
        }
        let mut parts = text.split('\n').peekable();
        while let Some(part) = parts.next() {
            self.pending.push_str(part);
            if parts.peek().is_none() {
                self.pending_units += part.encode_utf16().count();
                if self.pending_units > 65536 {
                    self.pending.clear();
                    self.pending_units = 0;
                }
            } else {
                let mut line = mem::take(&mut self.pending);
                if line.ends_with('\r') {
                    line.pop();
                }
                self.pending_units = 0;
                self.push_line(line, lines);
            }
        }
    }

    fn feed(&mut self, channel: u8, contents: &[u8]) -> Option<Vec<u8>> {
        let mut lines = Vec::new();
        let model = matches!(self.mode, Mode::Model);
        if model && matches!(channel, 0 | 1) && !contents.is_empty() {
            append(BUILD_LOG, contents).ok()?;
        }
        let log = |text: &str| -> Result<(), Failure> {
            if !model && !text.is_empty() {
                append(LOG, text.as_bytes())?;
            }
            Ok(())
        };
        match channel {
            0 => {
                let text = self.stdout.decode(contents);
                log(&text).ok()?;
                self.lines(&text, &mut lines);
            }
            1 => log(&self.stderr.decode(contents)).ok()?,
            2 => {
                let tail = self.stdout.end();
                log(tail).ok()?;
                log(self.stderr.end()).ok()?;
                if !matches!(self.mode, Mode::Log) {
                    self.pending.push_str(tail);
                    if !self.pending.is_empty() {
                        let line = mem::take(&mut self.pending);
                        self.push_line(line, &mut lines);
                    }
                }
            }
            _ => return None,
        }
        serde_json::to_vec(&lines).ok()
    }
}

#[derive(serde::Deserialize)]
struct ModelStage {
    stage: String,
}

#[no_mangle]
pub extern "C" fn job_output_create(mode: u32) -> *mut JobOutput {
    Box::into_raw(Box::new(JobOutput {
        stdout: Utf8::default(),
        stderr: Utf8::default(),
        mode: match mode {
            1 => Mode::Lines,
            2 => Mode::Model,
            _ => Mode::Log,
        },
        pending: String::new(),
        pending_units: 0,
    }))
}

/// # Safety
/// Input is readable for length bytes and state is a live, exclusive handle.
#[no_mangle]
pub unsafe extern "C" fn job_output_feed(
    state: &mut JobOutput,
    input: *const u8,
    length: usize,
) -> u64 {
    let bytes = unsafe { from_raw_parts(input, length) };
    output(
        bytes
            .split_first()
            .and_then(|(&channel, bytes)| state.feed(channel, bytes)),
    )
}

/// # Safety
/// State is a live handle returned by job_output_create.
#[no_mangle]
pub unsafe extern "C" fn job_output_drop(state: *mut JobOutput) {
    drop(unsafe { Box::from_raw(state) });
}
