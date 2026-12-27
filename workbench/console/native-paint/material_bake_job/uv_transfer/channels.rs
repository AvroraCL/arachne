//! Newly placed or rebaked maps use the UV space in which they were added.
//! Existing channels on the same layer can still refer to an older layout.
use super::super::Tiling;
use super::{Binding, Point};
use std::collections::HashMap;

pub(in super::super) struct MapSource {
    channel: usize,
    source: String,
    first: Option<usize>,
}

impl MapSource {
    pub fn from_layer(entry: &serde_json::Value, channel: usize) -> Option<Self> {
        let name = crate::material_channels::CHANNELS[channel].name;
        let source = entry["documentMaps"][name]
            .as_str()
            .map(|id| format!("@{id}"))
            .or_else(|| entry["maps"][name].as_str().map(str::to_owned))?;
        Some(Self {
            channel,
            source,
            first: None,
        })
    }

    pub(super) fn consider(&mut self, index: usize, sources: Option<&HashMap<String, String>>) {
        let name = crate::material_channels::CHANNELS[self.channel].name;
        // Legacy records predate per-channel provenance. Keep their original
        // mapping until a newer record proves the source changed.
        if sources.is_none_or(|maps| maps.get(name) == Some(&self.source)) {
            self.first.get_or_insert(index);
        } else {
            self.first = None;
        }
    }

    pub(super) fn selected(maps: &[Self], index: usize) -> u8 {
        maps.iter()
            .filter(|map| map.first == Some(index))
            .fold(0, |bits, map| bits | (1 << map.channel))
    }
}

// Each mapped channel group owns a single lookup. Reuse a single tile buffer
// even for a layer with eight independently assigned channel revisions.
pub(in super::super) struct ChannelUvs<'a> {
    binding: &'a Binding,
    current: &'a [Point],
    start: usize,
    tiling: Option<(&'a Tiling, Point)>,
    previous: Option<u8>,
    mapped: Vec<Point>,
}

impl<'a> ChannelUvs<'a> {
    pub fn new(
        binding: &'a Binding,
        current: &'a [Point],
        start: usize,
        tiling: Option<&'a Tiling>,
    ) -> Self {
        Self {
            binding,
            current,
            start,
            tiling: tiling.map(|t| (t, t.rotation())),
            previous: None,
            mapped: Vec::new(),
        }
    }

    pub fn for_channel(&mut self, channel: usize) -> &[Point] {
        let transfer = self
            .binding
            .maps
            .iter()
            .find(|(channels, _)| channels & (1 << channel) != 0);
        if transfer.is_none() && self.tiling.is_none() {
            return self.current;
        }
        let group = transfer.map_or(0, |(channels, _)| *channels);
        if self.previous != Some(group) {
            self.mapped.clear();
            self.mapped
                .extend(self.current.iter().enumerate().map(|(i, &current)| {
                    let uv = transfer.map_or(current, |(_, map)| {
                        map.uv(self.start + i).unwrap_or([0.; 2])
                    });
                    self.tiling.map_or(uv, |(t, r)| t.transform(uv, r))
                }));
            self.previous = Some(group);
        }
        &self.mapped
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::material_channels::CHANNELS;
    use serde_json::json;

    #[test]
    fn maps_follow_their_last_contiguous_span_and_document_overlays() {
        let entry = json!({"maps":{"color":"a","roughness":"b","metallic":"c"},
                           "documentMaps":{"color":"board"}});
        let mut maps: Vec<_> = (0..CHANNELS.len())
            .filter_map(|i| MapSource::from_layer(&entry, i))
            .collect();
        let original = HashMap::from([
            ("color".into(), "a".into()),
            ("roughness".into(), "b".into()),
        ]);
        let edited = HashMap::from([
            ("color".into(), "@board".into()),
            ("roughness".into(), "b".into()),
        ]);
        for map in &mut maps {
            map.consider(0, None);
            map.consider(1, Some(&original));
            map.consider(2, Some(&edited));
        }
        let bit = |name| 1u8 << CHANNELS.iter().position(|c| c.name == name).unwrap();
        assert_eq!(MapSource::selected(&maps, 0), bit("roughness"));
        assert_eq!(MapSource::selected(&maps, 1), 0);
        assert_eq!(MapSource::selected(&maps, 2), bit("color"));
    }

    #[test]
    fn tiling_accepts_current_and_independently_reworked_coordinates() {
        use super::super::{Lookup, SCALE};
        use std::sync::Arc;
        let lookup = |x| {
            Arc::new(Lookup {
                side: 2,
                cells: vec![[x, 0]; 4],
            })
        };
        let binding = Binding {
            maps: vec![(0b0011, lookup(0)), (0b0100, lookup(SCALE as u16))],
            ..Default::default()
        };
        let uv = [[0.75, 0.25]];
        let t = Tiling {
            repeat_x: 2.,
            repeat_y: Some(1.),
            offset_x: 0.,
            offset_y: 0.,
            rotation: 0.,
        };
        let mut mapped = ChannelUvs::new(&binding, &uv, 2, Some(&t));
        assert_eq!(mapped.for_channel(0), &[[-0.5, 0.]]);
        assert_eq!(mapped.for_channel(1), &[[-0.5, 0.]]);
        assert_eq!(mapped.for_channel(2), &[[1.5, 0.]]);
        assert_eq!(mapped.for_channel(3), &[[1., 0.25]]);
        assert_eq!(mapped.for_channel(0), &[[-0.5, 0.]]);
    }
}
