//! A sealed, cumulative edit relative to an immutable base. No recovery
//! request ever writes to the working document, history or formal save.
use super::*;
use crate::transaction::{storage_root, write};
use std::fs;

fn regular(path: &str) -> Option<Vec<u8>> {
    let file = storage_root().join(path);
    if !fs::symlink_metadata(&file).ok()?.is_file() {
        return None;
    }
    fs::read(file).ok()
}

pub(crate) fn journal(operation: u32, bytes: &[u8]) -> Option<Vec<u8>> {
    let (key, arg): (&str, &RawValue) = serde_json::from_slice(bytes).ok()?;
    let (stem, kind) = key.split_once('.')?;
    if stem.len() != 46
        || !stem.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || !matches!(kind, "pending" | "saved")
        || !fs::symlink_metadata(storage_root().join(".edit-recovery"))
            .ok()?
            .is_dir()
    {
        return None;
    }
    let path = format!(".edit-recovery/{key}.json");
    let base_path = format!(".edit-recovery/{stem}.base.json");
    if operation == 7 {
        if kind != "pending" {
            return None;
        }
        let (event, previous): (&RawValue, Option<&str>) = serde_json::from_str(arg.get()).ok()?;
        let edit: Edit<'_> = serde_json::from_str(event.get()).ok()?;
        if edit.packed {
            return None;
        }
        let base = if edit.retained.is_empty() && !edit.hdr {
            None
        } else {
            Some(match previous {
                Some(hash) if valid_hash(hash) => hash.to_owned(),
                _ => digest_hex(Sha256::digest(regular(&base_path)?)),
            })
        };
        let mut hash = Sha256::new();
        hash.update(base.as_deref().unwrap_or_default());
        hash.update(event.get());
        let data = serde_json::to_vec(&(digest_hex(hash.finalize()), &base, event)).ok()?;
        // The random stem belongs to one writer for this burst. Stage the
        // record beside its destination, outside the draft transaction tree.
        let temp = format!(".edit-recovery/{stem}.tmp");
        // Close before publishing. Process crashes leave the previous valid
        // record or this complete record. The regular draft still fsyncs.
        write(&temp, &data, false).ok()?;
        if replace(&temp, &path).is_err() {
            let _ = fs::remove_file(storage_root().join(temp));
            return None;
        }
        return serde_json::to_vec(&json!({"base":base})).ok();
    }
    let id: &str = serde_json::from_str(arg.get()).ok()?;
    let data = regular(&path)?;
    let (digest, base, event): (&str, Option<&str>, &RawValue) =
        serde_json::from_slice(&data).ok()?;
    let mut hash = Sha256::new();
    hash.update(base.unwrap_or_default());
    hash.update(event.get());
    if digest_hex(hash.finalize()) != digest {
        return None;
    }
    let edit: Edit<'_> = serde_json::from_str(event.get()).ok()?;
    if edit.packed {
        return None;
    }
    let base_bytes;
    let parent = if let Some(expected) = base {
        base_bytes = regular(&base_path)?;
        if digest_hex(Sha256::digest(&base_bytes)) != expected {
            return None;
        }
        let doc: Document<'_> = serde_json::from_slice(&base_bytes).ok()?;
        if document_id(&doc).as_deref() != Some(id) || revision(&doc)? != edit.expected {
            return None;
        }
        doc
    } else {
        Document::new()
    };
    let restored = expand(&parent, &edit)?;
    let doc = fields(&restored)?;
    if document_id(&doc).as_deref() != Some(id)
        || revision(&doc)? <= edit.expected
        || doc.get("workflowType")?.get() != r#""pbr_paint""#
    {
        return None;
    }
    validate_project(|key| doc.get(key).copied()).ok()?;
    Some(restored.get().as_bytes().to_vec())
}
