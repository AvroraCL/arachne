//! Check frozen project inputs and baked outputs without buffering whole files.

use arachne_paint::file_hash::{copy_verified_file, digest_hex, update_sha256};
use arachne_paint::png_size_matches;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Check {
    pub(crate) file: PathBuf,
    pub(crate) sha256: String,
    pub(crate) png_size: Option<[u32; 2]>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Reason {
    Changed,
    Missing,
    Unreadable,
}

impl From<io::Error> for Reason {
    fn from(error: io::Error) -> Self {
        if error.kind() == io::ErrorKind::NotFound {
            Self::Missing
        } else {
            Self::Unreadable
        }
    }
}

#[derive(Serialize)]
struct Failure {
    index: usize,
    reason: Reason,
}

pub(crate) fn verify_reader(
    mut file: impl Read,
    check: &Check,
    buffer: &mut [u8],
) -> Result<(), Reason> {
    let mut digest = Sha256::new();
    if let Some([width, height]) = check.png_size {
        let mut header = [0; 24];
        if let Err(error) = file.read_exact(&mut header) {
            return Err(if error.kind() == io::ErrorKind::UnexpectedEof {
                Reason::Changed
            } else {
                error.into()
            });
        }
        if !png_size_matches(&header, [width, height]) {
            return Err(Reason::Changed);
        }
        digest.update(header);
    }
    update_sha256(file, &mut digest, buffer)?;
    if digest_hex(digest.finalize()) != check.sha256 {
        return Err(Reason::Changed);
    }
    Ok(())
}

fn first_failure(checks: &[Check]) -> Option<Failure> {
    let mut buffer = vec![0; 512 * 1024];
    checks.iter().enumerate().find_map(|(index, check)| {
        File::open(&check.file)
            .map_err(Reason::from)
            .and_then(|file| verify_reader(file, check, &mut buffer))
            .err()
            .map(|reason| Failure { index, reason })
    })
}

pub(crate) fn verify(
    input: impl Read,
    output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let checks: Vec<Check> = serde_json::from_reader(input)?;
    serde_json::to_writer(output, &first_failure(&checks))?;
    Ok(())
}

#[derive(Deserialize)]
struct Copies {
    source: PathBuf,
    destination: PathBuf,
    files: Vec<CopyFile>,
}

#[derive(Deserialize)]
struct CopyFile {
    file: String,
    sha256: String,
    #[serde(default)]
    sidecar: bool,
}

fn first_copy_failure(request: &Copies) -> Option<Failure> {
    let mut copied = HashMap::<&str, &str>::new();
    for (index, item) in request.files.iter().enumerate() {
        let fail = |reason| Some(Failure { index, reason });
        if Path::new(&item.file).file_name().and_then(|name| name.to_str()) != Some(&item.file) {
            return fail(Reason::Unreadable);
        }
        if item.sidecar {
            if let Some(&previous) = copied.get(item.file.as_str()) {
                if previous != item.sha256 {
                    return fail(Reason::Changed);
                }
                continue;
            }
        }
        let source = request.source.join(&item.file);
        let destination = request.destination.join(&item.file);
        match copy_verified_file(&source, &destination, &item.sha256) {
            Ok(true) => (),
            Ok(false) => return fail(Reason::Changed),
            Err(error) => return fail(error.into()),
        }
        if item.sidecar {
            copied.insert(&item.file, &item.sha256);
            let companion = format!("{}.ttf", item.file);
            let source = request.source.join(&companion);
            if source.exists() {
                if let Err(error) = fs::copy(source, request.destination.join(companion)) {
                    return fail(error.into());
                }
            }
        }
    }
    None
}

pub(crate) fn copy_project_assets(
    input: impl Read,
    output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let request: Copies = serde_json::from_reader(input)?;
    serde_json::to_writer(output, &first_copy_failure(&request))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_header_and_every_byte_with_a_small_buffer() {
        let mut png = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png, 3, 2);
            encoder.set_color(png::ColorType::Rgba);
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&[42; 24])
                .unwrap();
        }
        let mut check = Check {
            file: PathBuf::new(),
            sha256: digest_hex(Sha256::digest(&png)),
            png_size: Some([3, 2]),
        };
        let mut buffer = [0; 5];
        assert_eq!(verify_reader(&png[..], &check, &mut buffer), Ok(()));
        assert_eq!(
            verify_reader(&png[..20], &check, &mut buffer),
            Err(Reason::Changed)
        );
        check.png_size = Some([2, 3]);
        assert_eq!(
            verify_reader(&png[..], &check, &mut buffer),
            Err(Reason::Changed)
        );
        check.png_size = None;
        assert_eq!(verify_reader(&png[..], &check, &mut buffer), Ok(()));
        png[32] ^= 1;
        assert_eq!(
            verify_reader(&png[..], &check, &mut buffer),
            Err(Reason::Changed)
        );
    }
}
