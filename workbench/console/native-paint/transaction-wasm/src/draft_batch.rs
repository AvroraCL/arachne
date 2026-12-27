//! Publish a burst of edits as one atomic draft, retaining each undo step.
//! Missing data is never guessed. Explicit null slots borrow immutable values
//! from the revision just checked, never from a different project or a cache.
use super::*;

#[path = "draft_strokes.rs"]
mod draft_strokes;
#[path = "edit_journal.rs"]
mod edit_journal;
pub(super) use edit_journal::journal;

#[derive(Deserialize, Serialize)]
struct Edit<'a> {
    expected: u64,
    #[serde(borrow)]
    document: &'a RawValue,
    operation: BTreeMap<&'a str, &'a RawValue>,
    retained: Vec<String>,
    hdr: bool,
    #[serde(default, skip_serializing)]
    packed: bool,
}

fn fields(raw: &RawValue) -> Option<Document<'_>> {
    serde_json::from_str(raw.get()).ok()
}

fn sky<'a>(paint: &Document<'a>) -> Option<&'a RawValue> {
    let lighting = fields(paint.get("renderLighting")?)?;
    let world = fields(lighting.get("world")?)?;
    world.get("hdr").copied()
}

// Borrowed RawValues point inside the exact input. Substitute only complete
// validated JSON values, in document order, without decoding large strings.
fn expand<'a>(previous: &Document<'_>, edit: &Edit<'a>) -> Option<Cow<'a, RawValue>> {
    if edit.retained.is_empty() && !edit.hdr && !edit.packed {
        return Some(Cow::Borrowed(edit.document));
    }
    let before = fields(previous.get("paint")?)?;
    let after = fields(fields(edit.document)?.get("paint")?)?;
    let input = edit.document.get();
    let mut slots = if edit.packed {
        if !edit.retained.is_empty() || edit.hdr {
            return None;
        }
        draft_strokes::slots(&before, &after)?
    } else {
        Vec::new()
    };
    for key in &edit.retained {
        slots.push((*after.get(key)?, *before.get(key)?));
    }
    if edit.hdr {
        let source = sky(&before)?;
        if !source.get().starts_with('"') {
            return None;
        }
        slots.push((sky(&after)?, source));
    }
    slots.sort_unstable_by_key(|(slot, _)| slot.get().as_ptr());
    let mut result = String::new();
    let length = slots.iter().try_fold(input.len(), |n, (_, value)| {
        n.checked_add(value.get().len())
    })?;
    result.try_reserve(length).ok()?;
    let mut cursor = 0;
    for (slot, source) in slots {
        let start = (slot.get().as_ptr() as usize).checked_sub(input.as_ptr() as usize)?;
        if (!edit.packed && slot.get() != "null") || !input.get(start..)?.starts_with(slot.get()) {
            return None;
        }
        result.push_str(input.get(cursor..start)?);
        result.push_str(source.get());
        cursor = start + slot.get().len();
    }
    result.push_str(input.get(cursor..)?);
    Some(Cow::Owned(RawValue::from_string(result).ok()?))
}

pub(super) fn commit(bytes: &[u8], packed: bool) -> Option<Vec<u8>> {
    let (options, edits): (Options, Vec<Edit<'_>>) = serde_json::from_slice(bytes).ok()?;
    if !options.draft || options.weld_start.is_some() || !(1..=16).contains(&edits.len()) {
        return None;
    }
    if edits.iter().any(|e| e.packed) != packed {
        return None;
    }
    let previous = match read_working() {
        Ok(raw) => raw,
        Err(error) => return Some(error.response()),
    };
    if !matches_base(options.expected_file.as_deref()) {
        return Some(br#"{"baseChanged":true}"#.to_vec());
    }
    let mut before = Cow::Borrowed(serde_json::from_slice::<&RawValue>(&previous).ok()?);
    let record = read_index_file()?;
    let mut history = read_index(&record)?;
    let mut log = Vec::with_capacity(edits.len());
    for edit in edits {
        let current = fields(&before)?;
        let actual = revision(&current)?;
        if actual != edit.expected {
            return serde_json::to_vec(&json!({"conflict":actual})).ok();
        }
        let after = expand(&current, &edit)?;
        let document = fields(&after)?;
        let number = revision(&document)?;
        if actual.checked_add(1)? != number
            || document_id(&current)? != document_id(&document)?
            || document.get("workflowType")?.get() != "\"pbr_paint\""
        {
            return history_error("草稿工程或修订无效");
        }
        if let Err(error) = validate_project(|key| document.get(key).copied()) {
            return history_error(error);
        }
        let time: String = serde_json::from_str(document.get("updated")?.get()).ok()?;
        log.push((number, time, edit.operation));
        history = History::Indexed(append_index(history, &before, &after, &options)?);
        before = after;
    }
    let History::Indexed(index) = history else {
        return None;
    };
    let entries = log
        .iter_mut()
        .map(|(n, t, fields)| (*n, t.as_str(), std::mem::take(fields)));
    publish_revision(
        &options,
        fields(&before)?,
        &index,
        entries,
        false,
        true,
    )
}
