//! Resolve the same digest markers as the browser, inside one private draft
//! batch only. No marker can reach a saved draft, undo snapshot or journal.
use super::*;

#[derive(Deserialize)]
struct Board<'a> {
    #[serde(borrow)]
    layers: Vec<Layer<'a>>,
}

#[derive(Deserialize)]
struct Layer<'a> {
    id: String,
    #[serde(default, borrow)]
    strokes: Option<Vec<Stroke<'a>>>,
    #[serde(default, borrow, rename = "maskStrokes")]
    mask: Option<Vec<Stroke<'a>>>,
}

#[derive(Deserialize)]
struct Stroke<'a> {
    #[serde(default, borrow, rename = "strokeBlock")]
    block: Option<&'a RawValue>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Marker<'a> {
    sha256: &'a str,
}

fn boards<'a>(paint: &Document<'a>) -> Option<BTreeMap<String, Board<'a>>> {
    serde_json::from_str(paint.get("imageDocuments")?.get()).ok()
}

pub(super) fn slots<'a, 'b>(
    before: &Document<'a>,
    after: &Document<'b>,
) -> Option<Vec<(&'b RawValue, &'a RawValue)>> {
    let mut slots = Vec::new();
    let original = boards(before)?;
    for (key, board) in boards(after)? {
        let old: BTreeMap<_, _> = original
            .get(&key)
            .into_iter()
            .flat_map(|image| &image.layers)
            .map(|layer| (&layer.id, layer))
            .collect();
        for layer in &board.layers {
            for (is_mask, list) in [(false, &layer.strokes), (true, &layer.mask)] {
                let Some(list) = list else { continue };
                for (index, stroke) in list.iter().enumerate() {
                    let Some(slot) = stroke.block.filter(|b| !b.get().starts_with('"')) else {
                        continue;
                    };
                    let marker: Marker<'_> = serde_json::from_str(slot.get()).ok()?;
                    let prior = old.get(&layer.id)?;
                    let source = if is_mask { &prior.mask } else { &prior.strokes }
                        .as_ref()?
                        .get(index)?
                        .block?;
                    // The normal base64 wire borrows directly. Imported
                    // documents may use JSON escaped slashes instead.
                    let text = match serde_json::from_str::<&str>(source.get()) {
                        Ok(text) => Cow::Borrowed(text),
                        Err(_) => Cow::Owned(serde_json::from_str::<String>(source.get()).ok()?),
                    };
                    if digest_hex(Sha256::digest(text.as_bytes())) != marker.sha256 {
                        return None;
                    }
                    slots.push((slot, source));
                }
            }
        }
    }
    (!slots.is_empty()).then_some(slots)
}
