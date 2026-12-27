//! Fast-start, single-chunk tracks for low-delay AVC and optional stereo AAC-LC.
//! Only tables cross the WASM boundary. Encoded samples remain in browser blobs.
use serde::Deserialize;

// H.264 Table A-1, starting at the existing HD encoder level. Check both
// MaxFS and MaxMBPS, then let WebCodecs probe the matching encoder levels.
pub(crate) fn next_avc_level(width: u32, height: u32, fps: f64, after: u32) -> u32 {
    const LIMITS: [(u32, u64, u64); 7] = [
        (42, 8_704, 522_240),
        (50, 22_080, 589_824),
        (51, 36_864, 983_040),
        (52, 36_864, 2_073_600),
        (60, 139_264, 4_177_920),
        (61, 139_264, 8_355_840),
        (62, 139_264, 16_711_680),
    ];
    let x = u64::from(width.div_ceil(16));
    let y = u64::from(height.div_ceil(16));
    let blocks = x * y;
    for (level, area, rate) in LIMITS {
        if level > after
            && blocks <= area
            && x.max(y).pow(2) <= 8 * area
            && blocks as f64 * fps <= rate as f64
        {
            return level;
        }
    }
    0
}

#[derive(Deserialize)]
struct Movie {
    width: u16,
    height: u16,
    fps: u32,
    step: u32,
    // Exact source-frame span, including the last partial stride.
    duration: Option<u32>,
    avcc: Vec<u8>,
    video: Vec<u32>,
    sync: Vec<u32>,
    audio: Vec<u32>,
    priming: u32,
    #[serde(default)]
    credits: String,
}
#[derive(Default)]
struct Writer(Vec<u8>);
impl Writer {
    fn raw(&mut self, b: &[u8]) {
        self.0.extend_from_slice(b);
    }
    fn word(&mut self, n: u32) {
        self.raw(&n.to_be_bytes());
    }
    fn words(&mut self, ns: &[u32]) {
        for &n in ns {
            self.word(n);
        }
    }
    fn short(&mut self, n: u16) {
        self.raw(&n.to_be_bytes());
    }
    fn patch(&mut self, at: usize, n: u32) {
        self.0[at..at + 4].copy_from_slice(&n.to_be_bytes());
    }
    fn atom(&mut self, name: &[u8; 4], f: impl FnOnce(&mut Self)) {
        let start = self.0.len();
        self.word(0);
        self.raw(name);
        f(self);
        self.patch(start, (self.0.len() - start) as u32);
    }
    fn matrix(&mut self) {
        self.words(&[65536, 0, 0, 0, 65536, 0, 0, 0, 1 << 30]);
    }
    fn track(&mut self, m: &Movie, duration: u32, audio: bool) -> usize {
        let sizes = if audio { &m.audio } else { &m.video };
        let count = sizes.len() as u32;
        let (delta, rate) = if audio {
            (1024, 48000)
        } else {
            (m.step, m.fps)
        };
        let mut offset = 0;
        self.atom(b"trak", |w| {
            w.atom(b"tkhd", |w| {
                w.words(&[
                    7,
                    0,
                    0,
                    if audio { 2 } else { 1 },
                    0,
                    duration,
                    0,
                    0,
                    0,
                    if audio { 1 << 24 } else { 0 },
                ]);
                w.matrix();
                if audio {
                    w.words(&[0, 0]);
                } else {
                    w.words(&[(m.width as u32) << 16, (m.height as u32) << 16]);
                }
            });
            if audio {
                w.atom(b"edts", |w| {
                    w.atom(b"elst", |w| w.words(&[0, 1, duration, m.priming, 65536]))
                });
            }
            w.atom(b"mdia", |w| {
                w.atom(b"mdhd", |w| {
                    let length = if audio { count * delta } else { duration };
                    w.words(&[0, 0, 0, rate, length, 0x55c40000])
                });
                w.atom(b"hdlr", |w| {
                    w.words(&[0, 0]);
                    w.raw(if audio { b"soun" } else { b"vide" });
                    w.words(&[0, 0, 0]);
                    w.raw(b"Arachne\0");
                });
                w.atom(b"minf", |w| {
                    if audio {
                        w.atom(b"smhd", |w| w.words(&[0, 0]));
                    } else {
                        w.atom(b"vmhd", |w| w.words(&[1, 0, 0]));
                    }
                    w.atom(b"dinf", |w| {
                        w.atom(b"dref", |w| {
                            w.words(&[0, 1]);
                            w.atom(b"url ", |w| w.word(1));
                        })
                    });
                    w.atom(b"stbl", |w| {
                        w.atom(b"stsd", |w| {
                            w.words(&[0, 1]);
                            if audio {
                                w.atom(b"mp4a", |w| {
                                    w.words(&[0, 1, 0, 0, 0x00020010, 0, 48000 << 16]);
                                    w.atom(b"esds", |w| {
                                        // ES descriptor, AAC-LC AudioSpecificConfig 48 kHz stereo, SL descriptor.
                                        w.word(0);
                                        w.raw(&[3, 25, 0, 2, 0, 4, 17, 0x40, 0x15, 0, 0, 0]);
                                        w.words(&[128000, 128000]);
                                        w.raw(&[5, 2, 0x11, 0x90, 6, 1, 2]);
                                    });
                                });
                            } else {
                                w.atom(b"avc1", |w| {
                                    w.words(&[0, 1, 0, 0, 0, 0]);
                                    w.short(m.width);
                                    w.short(m.height);
                                    w.words(&[72 << 16, 72 << 16, 0]);
                                    w.short(1);
                                    w.raw(&[0; 32]);
                                    w.short(24);
                                    w.short(0xffff);
                                    w.atom(b"avcC", |w| w.raw(&m.avcc));
                                });
                            }
                        });
                        w.atom(b"stts", |w| {
                            if audio || duration == count * delta {
                                w.words(&[0, 1, count, delta]);
                            } else if count == 1 {
                                w.words(&[0, 1, count, duration]);
                            } else {
                                let last = duration - (count - 1) * delta;
                                w.words(&[0, 2, count - 1, delta, 1, last]);
                            }
                        });
                        if !audio {
                            w.atom(b"stss", |w| {
                                w.words(&[0, m.sync.len() as u32]);
                                w.words(&m.sync);
                            });
                        }
                        w.atom(b"stsc", |w| w.words(&[0, 1, 1, count, 1]));
                        w.atom(b"stsz", |w| {
                            w.words(&[0, 0, count]);
                            w.words(sizes);
                        });
                        w.atom(b"stco", |w| {
                            w.words(&[0, 1]);
                            offset = w.0.len();
                            w.word(0);
                        });
                        if audio {
                            // QuickTime Appendix G. Pair the explicit elst offset with
                            // one AAC pre-roll packet so players don't apply a second,
                            // implicit encoder delay. This also covers short edits.
                            w.atom(b"sgpd", |w| {
                                w.word(1 << 24);
                                w.raw(b"roll");
                                w.words(&[2, 1]);
                                w.short(u16::MAX); // signed roll_distance = -1
                            });
                            w.atom(b"sbgp", |w| {
                                w.word(0);
                                w.raw(b"roll");
                                w.words(&[1, count, 1]);
                            });
                        }
                    });
                });
            });
        });
        offset
    }
}

pub(crate) fn header(bytes: &[u8]) -> Option<Vec<u8>> {
    let m: Movie = serde_json::from_slice(bytes).ok()?;
    if m.credits.len() > 16384
        || m.width == 0
        || m.height == 0
        || m.avcc.len() < 7
        || m.avcc[0] != 1
        || m.video.is_empty()
        || m.video.len() > 100001
        || m.audio.len() > 4000000
        || m.priming > i32::MAX as u32
        || m.priming != 0 && m.priming >= m.audio.len() as u32 * 1024
        || !(1..=120).contains(&m.fps)
        || m.step == 0
        || m.sync.first() != Some(&1)
        || m.sync.windows(2).any(|v| v[0] >= v[1])
        || *m.sync.last()? as usize > m.video.len()
    {
        return None;
    }
    let full = (m.video.len() as u32).checked_mul(m.step)?;
    let duration = m.duration.unwrap_or(full);
    if duration <= full - m.step || duration > full {
        return None;
    }
    let sum = |a: &[u32]| a.iter().try_fold(0u32, |s, &n| s.checked_add(n));
    let video = sum(&m.video)?;
    let media = video.checked_add(sum(&m.audio)?)?.checked_add(8)?;
    let mut w = Writer::default();
    w.atom(b"ftyp", |w| {
        w.raw(b"isom");
        w.word(512);
        w.raw(b"isomiso2avc1mp41");
    });
    let mut offsets = [0; 2];
    w.atom(b"moov", |w| {
        w.atom(b"mvhd", |w| {
            w.words(&[0, 0, 0, m.fps, duration, 65536, 1 << 24, 0, 0]);
            w.matrix();
            w.words(&[0, 0, 0, 0, 0, 0, 3]);
        });
        offsets[0] = w.track(&m, duration, false);
        if !m.audio.is_empty() {
            offsets[1] = w.track(&m, duration, true);
        }
        // Keep attribution with the exported movie. Write it before patching
        // both chunk offsets, as metadata is part of the fast-start header.
        if !m.credits.is_empty() {
            w.atom(b"udta", |w| {
                w.atom(b"meta", |w| {
                    w.word(0);
                    w.atom(b"hdlr", |w| {
                        w.words(&[0, 0]);
                        w.raw(b"mdirappl");
                        w.words(&[0, 0]);
                        w.raw(&[0]);
                    });
                    w.atom(b"ilst", |w| {
                        w.atom(b"\xa9cmt", |w| {
                            w.atom(b"data", |w| {
                                w.words(&[1, 0]); // UTF-8, default locale
                                w.raw(m.credits.as_bytes());
                            });
                        });
                    });
                });
            });
        }
    });
    (w.0.len() as u32).checked_add(media)?;
    w.word(media);
    w.raw(b"mdat");
    let first = w.0.len() as u32;
    w.patch(offsets[0], first);
    if offsets[1] > 0 {
        w.patch(offsets[1], first + video);
    }
    Some(w.0)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_aac_delay_is_paired_with_one_roll_group_for_every_packet() {
        let mut spec = serde_json::json!({"width":320,"height":240,"avcc":[1,2,3,4,5,6,7],
            "fps":24,"step":2,"duration":5,"video":[5,6,7],"sync":[1],
            "audio":vec![12;13],"priming":2112});
        let data = header(spec.to_string().as_bytes()).unwrap();
        let table = |tag| {
            let i = data.windows(4).position(|b| b == tag).unwrap();
            let size = u32::from_be_bytes(data[i - 4..i].try_into().unwrap()) as usize;
            &data[i + 4..i - 4 + size]
        };
        assert_eq!(table(b"sgpd"), b"\x01\0\0\0roll\0\0\0\x02\0\0\0\x01\xff\xff");
        assert_eq!(table(b"sbgp"), b"\0\0\0\0roll\0\0\0\x01\0\0\0\x0d\0\0\0\x01");
        assert_eq!(&table(b"elst")[12..16], &2112_u32.to_be_bytes());
        spec["priming"] = serde_json::json!(13 * 1024);
        assert!(header(spec.to_string().as_bytes()).is_none());
        spec["priming"] = serde_json::json!(0);
        spec["audio"] = serde_json::json!([]);
        let silent = header(spec.to_string().as_bytes()).unwrap();
        assert!(!silent.windows(4).any(|s| s == b"sgpd" || s == b"sbgp"));
    }

    #[test]
    fn avc_level_accounts_for_size_orientation_and_sample_rate() {
        assert_eq!(next_avc_level(1920, 1080, 60., 0), 42);
        assert_eq!(next_avc_level(1080, 1920, 60., 42), 50);
        assert_eq!(next_avc_level(1920, 1440, 24., 0), 50);
        assert_eq!(next_avc_level(1920, 1440, 60., 0), 51);
        for (w, h) in [(3840, 2160), (2160, 3840)] {
            assert_eq!(next_avc_level(w, h, 30., 0), 51);
            assert_eq!(next_avc_level(w, h, 60., 0), 52);
            assert_eq!(next_avc_level(w, h, 120., 0), 60);
            assert_eq!(next_avc_level(w, h, 60., 62), 0);
        }
        assert_eq!(next_avc_level(8192, 8192, 24., 0), 0);
    }

    #[test]
    fn partial_stride_keeps_the_selected_end_on_both_tracks() {
        let mut spec = serde_json::json!({"width":128,"height":128,"avcc":[1,1,1,1,1,1,1],
            "fps":25,"step":3,"duration":5,"video":[32,20],"sync":[1],"audio":[21,20],"priming":0});
        let words = |data: &[u8], name: &[u8], n: usize| {
            let position = data.windows(4).position(|w| w == name).unwrap() + 4;
            data[position..position + n * 4]
                .chunks_exact(4)
                .map(|bytes| u32::from_be_bytes(bytes.try_into().unwrap()))
                .collect::<Vec<_>>()
        };
        let data = header(spec.to_string().as_bytes()).unwrap();
        assert_eq!(words(&data, b"mvhd", 5)[4], 5);
        assert_eq!(words(&data, b"mdhd", 5)[4], 5);
        assert_eq!(words(&data, b"stts", 6), [0, 2, 1, 3, 1, 2]);
        assert_eq!(words(&data, b"elst", 3)[2], 5);
        for invalid in [0, 3, 7] {
            spec["duration"] = serde_json::json!(invalid);
            assert!(header(spec.to_string().as_bytes()).is_none());
        }
        spec["duration"] = serde_json::json!(2);
        spec["video"] = serde_json::json!([32]);
        let single = header(spec.to_string().as_bytes()).unwrap();
        assert_eq!(words(&single, b"stts", 4), [0, 1, 1, 2]);
    }

    #[test]
    fn offsets_and_durations() {
        let mut spec = serde_json::json!({"width":320,"height":180,"avcc":[1,1,1,1,1,1,1],"fps":24,"step":2,
            "video":[150,100],"sync":[1],"audio":[12,15],"priming":0});
        let data = header(spec.to_string().as_bytes()).unwrap();
        let offsets: Vec<_> = data
            .windows(16)
            .filter(|s| &s[..4] == b"stco")
            .map(|s| u32::from_be_bytes(s[12..].try_into().unwrap()))
            .collect();
        assert_eq!(offsets, [data.len() as u32, data.len() as u32 + 250]);
        assert_eq!(&data[data.len() - 4..], b"mdat");
        spec["credits"] = serde_json::json!("配乐 credits");
        let tagged = header(spec.to_string().as_bytes()).unwrap();
        assert!(tagged.windows(4).any(|s| s == b"udta"));
        assert!(tagged.windows(7).any(|s| s == b"credits"));
        let offset = tagged.windows(16).find(|s| &s[..4] == b"stco").unwrap();
        assert_eq!(u32::from_be_bytes(offset[12..].try_into().unwrap()), tagged.len() as u32);
        spec["sync"] = serde_json::json!([2]);
        assert!(header(spec.to_string().as_bytes()).is_none());
    }
}
