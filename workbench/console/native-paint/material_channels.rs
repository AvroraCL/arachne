//! Native view of the same material catalog used by the editor.
//! Baked pixels omit the diagnostic byte at index 5 of the live preview.
use serde_json::Value;
use std::sync::LazyLock;

pub(crate) const CHANNEL_COUNT: usize = 8;
pub(crate) const LIVE_STRIDE: usize = 15;
const STATUS_OFFSET: usize = 5;
pub(crate) type Pixel = [u8; LIVE_STRIDE - 1];

pub(crate) struct Channel {
    pub name: &'static str,
    pub label: &'static str,
    pub file: &'static str,
    pub start: usize,
    pub live_start: usize,
    pub samples: usize,
    pub srgb: bool,
    pub default: &'static Value,
}

impl Channel {
    // Copied texture presets retain these PNG chunks byte for byte.
    pub(crate) fn png_tag(&self) -> u8 {
        if self.srgb { 1 } else { 2 }
    }
}

pub(crate) static CHANNELS: LazyLock<[Channel; CHANNEL_COUNT]> = LazyLock::new(|| {
    let mut channels: Vec<_> = crate::material_rules::channel_catalog()
        .iter()
        .map(|(name, spec)| {
            let live_start = spec["offset"].as_u64().expect("material channel offset") as usize;
            Channel {
                name,
                label: spec["name"].as_str().expect("material channel label"),
                file: spec["file"].as_str().expect("material channel file"),
                start: live_start - usize::from(live_start > STATUS_OFFSET),
                live_start,
                samples: match spec["type"].as_str() {
                    Some("color") => 3,
                    Some("scalar") => 1,
                    _ => panic!("unknown material channel type: {name}"),
                },
                srgb: spec["srgb"] == true,
                default: &spec["value"],
            }
        })
        .collect();
    // The graph and layer stack use physical order even with unordered JSON maps.
    channels.sort_unstable_by_key(|c| c.live_start);
    channels
        .try_into()
        .unwrap_or_else(|_| panic!("material channel count"))
});

pub(crate) fn channel(name: &str) -> Option<&'static Channel> {
    CHANNELS.iter().find(|spec| spec.name == name)
}

pub fn baked_material_files() -> impl ExactSizeIterator<Item = (&'static str, &'static str)> {
    CHANNELS.iter().map(|channel| (channel.name, channel.file))
}

#[test]
fn catalog_matches_packed_pixels_and_legacy_file_order() {
    let mut offset = 0;
    for (spec, name) in CHANNELS.iter().zip([
        "color",
        "metallic",
        "roughness",
        "normal",
        "height",
        "emission",
        "alpha",
        "ao",
    ]) {
        assert_eq!(spec.name, name);
        assert_eq!(spec.start, offset);
        assert_eq!(
            spec.live_start,
            offset + usize::from(offset >= STATUS_OFFSET)
        );
        assert!(!spec.default.is_null());
        offset += spec.samples;
    }
    assert_eq!(offset, std::mem::size_of::<Pixel>());
    assert!(baked_material_files().eq(crate::render_material_plan::channel_specs()));
}
