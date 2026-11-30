//! Check frozen project inputs and baked outputs without buffering whole files.

use arachne_paint::file_hash::{digest_hex, update_sha256};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::PathBuf;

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
        if &header[..8] != b"\x89PNG\r\n\x1a\n"
            || &header[12..16] != b"IHDR"
            || header[16..20] != width.to_be_bytes()
            || header[20..24] != height.to_be_bytes()
        {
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
