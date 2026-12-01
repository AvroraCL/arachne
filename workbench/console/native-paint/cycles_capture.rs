//! Prepare a Cycles viewport readback rectangle and identify completed frames.

use crate::cycles_viewport_plan::{CommandInbox, Plan};
use crate::render_png::fingerprint_render_png;
use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::Hasher;
use std::io;
use std::path::PathBuf;
use std::slice::from_raw_parts;
use std::time::{Duration, Instant};

pub(crate) struct Capture {
    pub(crate) left: u32,
    pub(crate) bottom: u32,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) zoom: f64,
}

pub(crate) fn capture_geometry(
    corners: &[[f64; 2]; 4],
    region: [u32; 2],
    framebuffer: [u32; 2],
    fit: bool,
) -> Option<Capture> {
    if region.contains(&0) || corners.iter().flatten().any(|n| !n.is_finite()) {
        return None;
    }
    let [left, bottom] = corners
        .iter()
        .fold([f64::INFINITY; 2], |[x, y], &[a, b]| [x.min(a), y.min(b)]);
    let [right, top] = corners
        .iter()
        .fold([f64::NEG_INFINITY; 2], |[x, y], &[a, b]| {
            [x.max(a), y.max(b)]
        });
    if fit {
        if right <= left || top <= bottom {
            return None;
        }
        let horizontal = f64::from(region[0]) / (right - left);
        let vertical = f64::from(region[1]) / (top - bottom);
        let scale = horizontal.min(vertical) * 0.98;
        let base = std::f64::consts::SQRT_2;
        let zoom = ((base * scale.sqrt() - base) * 50.0).clamp(-30.0, 550.0);
        return Some(Capture {
            left: 0,
            bottom: 0,
            width: 0,
            height: 0,
            zoom,
        });
    }
    let pixel = |value: f64, axis: usize| {
        let extent = f64::from(framebuffer[axis]);
        (value * extent / f64::from(region[axis]))
            .round_ties_even()
            .clamp(0.0, extent) as u32
    };
    let [left, bottom, right, top] = [
        pixel(left, 0),
        pixel(bottom, 1),
        pixel(right, 0),
        pixel(top, 1),
    ];
    let (width, height) = (right - left, top - bottom);
    (width.min(height) >= 16).then_some(Capture {
        left,
        bottom,
        width,
        height,
        zoom: 0.0,
    })
}

fn frame_identity(samples: &[f32]) -> Option<u64> {
    if !samples.iter().any(|n| *n != 0.0) {
        return None;
    }
    let bytes = unsafe {
        from_raw_parts(
            samples.as_ptr().cast::<u8>(),
            std::mem::size_of_val(samples),
        )
    };
    let mut hash = DefaultHasher::new();
    hash.write(bytes);
    Some(hash.finish())
}

const CAPTURE_INTERVAL: Duration = Duration::from_millis(75);
const RETAINED_FRAMES: u64 = 8;
const FIRST_REDRAW_DELAY: f64 = 0.016;
const SAMPLE_REDRAW_DELAY: f64 = 0.08;

pub struct FramePublisher {
    folder: PathBuf,
    inbox: CommandInbox,
    sequence: u64,
    revision: u64,
    number: u64,
    published_sequence: u64,
    last_capture: Option<Instant>,
    last_pixels: Option<(u64, u64)>,
    skip_draw: bool,
    first_redraw_pending: bool,
    sample_redraw_pending: bool,
}

impl FramePublisher {
    pub(crate) fn new(folder: PathBuf) -> Self {
        Self {
            inbox: CommandInbox::new(&folder),
            folder,
            sequence: 0,
            revision: 0,
            number: 0,
            published_sequence: 0,
            last_capture: None,
            last_pixels: None,
            skip_draw: false,
            first_redraw_pending: false,
            sample_redraw_pending: false,
        }
    }

    pub(crate) fn capture(&mut self, now: Instant) -> u8 {
        if std::mem::take(&mut self.skip_draw) {
            return 1;
        }
        if self.published_sequence == self.sequence
            && self
                .last_capture
                .is_some_and(|last| now.duration_since(last) < CAPTURE_INTERVAL)
        {
            return 2;
        }
        self.last_capture = Some(now);
        0
    }

    pub(crate) fn skip_draw(&mut self) {
        self.skip_draw = true;
    }

    pub(crate) fn reserve(&mut self, samples: &[f32]) -> u64 {
        let Some(digest) = frame_identity(samples) else {
            return 0;
        };
        let key = (self.revision, digest);
        if self.last_pixels == Some(key) {
            return 0;
        }
        self.last_pixels = Some(key);
        self.number += 1;
        self.number
    }

    pub(crate) fn path(&self, number: u64) -> PathBuf {
        self.folder.join(format!("frame-{number}.png"))
    }

    pub(crate) fn finish(&mut self, width: u32, height: u32) -> io::Result<Option<String>> {
        let check = fingerprint_render_png(&self.path(self.number), [width, height], None, false);
        if self.number > RETAINED_FRAMES {
            match fs::remove_file(self.path(self.number - RETAINED_FRAMES)) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        let sha256 = check?;
        if sha256.is_some() {
            self.published_sequence = self.sequence;
        }
        Ok(sha256)
    }
}

impl FramePublisher {
    pub(crate) fn command(&mut self, sequence: u64, revision: u64, skip_draw: bool) {
        self.sequence = sequence;
        self.revision = revision;
        self.skip_draw = skip_draw;
    }

    pub(crate) fn schedule_redraw(&mut self, first: bool) -> Option<f64> {
        if first && !self.first_redraw_pending {
            self.first_redraw_pending = true;
            return Some(FIRST_REDRAW_DELAY);
        }
        if !first && !self.sample_redraw_pending && !self.first_redraw_pending {
            self.sample_redraw_pending = true;
            return Some(SAMPLE_REDRAW_DELAY);
        }
        None
    }

    pub(crate) fn redraw_ready(&mut self, first: bool, paused: bool) -> bool {
        if first {
            self.first_redraw_pending = false;
        } else {
            self.sample_redraw_pending = false;
        }
        !paused
    }

    pub(crate) fn poll(
        &mut self,
        has_device: bool,
        exists: &mut bool,
    ) -> crate::blender_api::Result<Option<(Plan, Vec<u8>)>> {
        self.inbox.poll(has_device, exists)
    }
}

pub(crate) fn poll_delay(command_exists: bool, paused: bool) -> f64 {
    match (command_exists, paused) {
        (false, _) => 0.03,
        (true, true) => 0.025,
        (true, false) => 0.016,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_rounds_ties_to_even_and_clips_to_the_framebuffer() {
        let corners = [[-3.0, 21.5], [65.5, 21.5], [65.5, 89.0], [-3.0, 89.0]];
        let crop = capture_geometry(&corners, [100, 100], [100, 80], false).unwrap();
        assert_eq!(
            [crop.left, crop.bottom, crop.width, crop.height],
            [0, 17, 66, 54]
        );
        let crop = capture_geometry(&corners, [100, 100], [100, 100], false).unwrap();
        assert_eq!(
            [crop.left, crop.bottom, crop.width, crop.height],
            [0, 22, 66, 67]
        );
        assert!(capture_geometry(&corners, [100, 100], [12, 12], false).is_none());
    }

    #[test]
    fn capture_defers_samples_but_never_delays_a_new_camera_command() {
        let mut publisher = FramePublisher::new(PathBuf::new());
        let now = Instant::now();
        publisher.command(1, 3, true);
        assert_eq!(publisher.capture(now), 1);
        assert_eq!(publisher.capture(now), 0);
        publisher.published_sequence = 1;
        assert_eq!(publisher.capture(now), 2);
        assert_eq!(publisher.capture(now + CAPTURE_INTERVAL), 0);
        publisher.command(2, 3, false);
        assert_eq!(publisher.capture(now + CAPTURE_INTERVAL), 0);
        assert_eq!(publisher.reserve(&[0.0, -0.0]), 0);
        assert_eq!(publisher.reserve(&[0.25, 1.0]), 1);
        assert_eq!(publisher.reserve(&[0.25, 1.0]), 0);
        assert_eq!(publisher.reserve(&[0.25, 0.5]), 2);
        publisher.command(3, 4, false);
        assert_eq!(publisher.reserve(&[0.25, 0.5]), 3);
    }

    #[test]
    fn a_pending_sample_does_not_block_the_first_redraw() {
        let mut publisher = FramePublisher::new(PathBuf::new());
        assert_eq!(
            publisher.schedule_redraw(false).unwrap_or(0.0),
            SAMPLE_REDRAW_DELAY
        );
        assert_eq!(
            publisher.schedule_redraw(true).unwrap_or(0.0),
            FIRST_REDRAW_DELAY
        );
        assert_eq!(publisher.schedule_redraw(true).unwrap_or(0.0), 0.0);
        assert_eq!(publisher.schedule_redraw(false).unwrap_or(0.0), 0.0);
        assert!(!publisher.redraw_ready(true, true));
        assert!(publisher.redraw_ready(false, false));
        assert_eq!(
            publisher.schedule_redraw(false).unwrap_or(0.0),
            SAMPLE_REDRAW_DELAY
        );
        assert_eq!(arachne_cycles_command_poll_delay_v1(false, false), 0.03);
        assert_eq!(arachne_cycles_command_poll_delay_v1(true, true), 0.025);
        assert_eq!(arachne_cycles_command_poll_delay_v1(true, false), 0.016);
    }

    #[test]
    fn publication_validates_encoded_frames_and_retires_old_files(
    ) -> Result<(), Box<dyn std::error::Error>> {
        use std::time::SystemTime;
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 2, 3);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Sixteen);
            let mut writer = encoder.write_header()?;
            writer.write_image_data(&[0; 48])?;
            writer.finish()?;
        }
        let id = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let folder =
            std::env::temp_dir().join(format!("arachne-frame-{}-{id}", std::process::id()));
        fs::create_dir(&folder)?;
        let mut publisher = FramePublisher::new(folder.clone());
        publisher.command(1, 1, false);
        for number in 1..=RETAINED_FRAMES + 1 {
            assert_eq!(publisher.reserve(&[number as f32]), number);
            fs::write(publisher.path(number), &bytes)?;
            assert_eq!(
                publisher.finish(2, 3)?,
                Some(crate::file_hash::sha256_reader(&bytes[..])?)
            );
        }
        assert!(!publisher.path(1).exists());
        assert!(publisher.path(2).exists());
        assert_eq!(publisher.published_sequence, 1);
        assert!(publisher.finish(3, 2)?.is_none());
        fs::write(publisher.path(publisher.number), &bytes[..24])?;
        assert!(publisher.finish(2, 3)?.is_none());
        fs::remove_file(publisher.path(publisher.number))?;
        assert!(publisher.finish(2, 3).is_err());
        fs::remove_dir_all(folder)?;
        Ok(())
    }
}
