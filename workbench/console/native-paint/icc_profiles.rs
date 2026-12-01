//! Reproduce the workbench's GPL-3.0-only ICC profiles with bundled Little CMS.

use lcms2::{CIExyY, CIExyYTRIPLE, GlobalContext, Profile, Tag, TagSignature, ToneCurve, MLU};
use std::{fs, path::Path};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Chromaticities = [[f64; 2]; 3];

const D50: [f64; 2] = [0.3457, 0.3585];
const D65: [f64; 2] = [0.3127, 0.3290];
const ACES: [f64; 2] = [0.32168, 0.33767];

enum Curve {
    Gamma(f64),
    Lightness,
}

impl Curve {
    fn make(&self) -> Result<ToneCurve> {
        Ok(match self {
            Self::Gamma(value) => ToneCurve::new(*value),
            Self::Lightness => ToneCurve::new_parametric(
                4,
                &[3.0, 1.0 / 1.16, 0.16 / 1.16, 2700.0 / 24389.0, 0.08],
            )?,
        })
    }
}

enum Color {
    Rgb(Chromaticities, [f64; 2], Curve),
    Gray(f64),
    Lab,
}

struct ProfileSpec {
    family: &'static str,
    filename: &'static str,
    description: &'static str,
    color: Color,
}

const PROFILES: &[ProfileSpec] = &[
    ProfileSpec {
        family: "aces",
        filename: "ACEScg-linear.icc",
        description: "ACEScg - Arachne Linear RGB",
        color: Color::Rgb(
            [[0.713, 0.293], [0.165, 0.830], [0.128, 0.044]],
            ACES,
            Curve::Gamma(1.0),
        ),
    },
    ProfileSpec {
        family: "aces",
        filename: "ACES2065-1-linear.icc",
        description: "ACES2065-1 - Arachne Linear RGB",
        color: Color::Rgb(
            [[0.73470, 0.26530], [0.0, 1.0], [0.00010, -0.07700]],
            ACES,
            Curve::Gamma(1.0),
        ),
    },
    ProfileSpec {
        family: "linear-rgb",
        filename: "P3-D65-linear.icc",
        description: "P3-D65 - Arachne Linear RGB",
        color: Color::Rgb(
            [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]],
            D65,
            Curve::Gamma(1.0),
        ),
    },
    ProfileSpec {
        family: "linear-rgb",
        filename: "Rec2020-linear.icc",
        description: "Rec2020 - Arachne Linear RGB",
        color: Color::Rgb(
            [[0.708, 0.292], [0.170, 0.797], [0.131, 0.046]],
            D65,
            Curve::Gamma(1.0),
        ),
    },
    ProfileSpec {
        family: "linear-rgb",
        filename: "AdobeRGB-linear.icc",
        description: "AdobeRGB - Arachne Linear RGB",
        color: Color::Rgb(
            [[0.64, 0.33], [0.21, 0.71], [0.15, 0.06]],
            D65,
            Curve::Gamma(1.0),
        ),
    },
    ProfileSpec {
        family: "photo-video",
        filename: "Rec709-g24.icc",
        description: "Arachne Rec.709 Gamma 2.4",
        color: Color::Rgb(
            [[0.64, 0.33], [0.30, 0.60], [0.15, 0.06]],
            D65,
            Curve::Gamma(2.4),
        ),
    },
    ProfileSpec {
        family: "photo-video",
        filename: "ROMM-linear.icc",
        description: "Arachne Linear ProPhoto RGB",
        color: Color::Rgb(
            [[0.7347, 0.2653], [0.1596, 0.8404], [0.0366, 0.0001]],
            D50,
            Curve::Gamma(1.0),
        ),
    },
    ProfileSpec {
        family: "prepress",
        filename: "eciRGB-v2.icc",
        description: "Arachne eciRGB v2",
        color: Color::Rgb(
            [[0.67, 0.33], [0.21, 0.71], [0.14, 0.08]],
            D50,
            Curve::Lightness,
        ),
    },
    ProfileSpec {
        family: "gray",
        filename: "Gray-g22.icc",
        description: "Arachne Gray Gamma 2.2",
        color: Color::Gray(2.2),
    },
    ProfileSpec {
        family: "gray",
        filename: "Gray-linear.icc",
        description: "Arachne Linear Gray",
        color: Color::Gray(1.0),
    },
    ProfileSpec {
        family: "lab",
        filename: "Lab-D50.icc",
        description: "Arachne CIELAB D50",
        color: Color::Lab,
    },
];

fn xy([x, y]: [f64; 2]) -> CIExyY {
    CIExyY { x, y, Y: 1.0 }
}

fn encode(spec: &ProfileSpec) -> Result<Vec<u8>> {
    let mut profile = match &spec.color {
        Color::Rgb(primaries, white, curve) => {
            let curve = curve.make()?;
            let [red, green, blue] = primaries.map(xy);
            Profile::new_rgb(
                &xy(*white),
                &CIExyYTRIPLE {
                    Red: red,
                    Green: green,
                    Blue: blue,
                },
                &[&curve; 3],
            )?
        }
        Color::Gray(gamma) => Profile::new_gray(&xy(D50), &ToneCurve::new(*gamma))?,
        Color::Lab => {
            // Little CMS's default D50 for v4 Lab, converted from XYZ.
            let sum = 0.9642 + 1.0 + 0.8249;
            Profile::new_lab4_context(GlobalContext::new(), &xy([0.9642 / sum, 1.0 / sum]))?
        }
    };
    for (tag, label) in [
        (TagSignature::ProfileDescriptionTag, spec.description),
        (
            TagSignature::CopyrightTag,
            "Arachne contributors, GPL-3.0-only",
        ),
    ] {
        let mut text = MLU::new(1);
        if !text.set_text_ascii(label, "en_US".into()) || !profile.write_tag(tag, Tag::MLU(&text)) {
            return Err(format!("ICC tag creation failed: {}", spec.filename).into());
        }
    }
    let mut bytes = profile.icc()?;
    // Reproduce the headers of the shipped profiles independently of the
    // system clock and build host. The ID is calculated after normalization.
    for (word, value) in bytes[24..36]
        .chunks_exact_mut(2)
        .zip([2026_u16, 1, 1, 0, 0, 0])
    {
        word.copy_from_slice(&value.to_be_bytes());
    }
    bytes[40..44].copy_from_slice(b"APPL");
    bytes[84..100].fill(0);
    let mut normalized = Profile::new_icc(&bytes)?;
    normalized.set_default_profile_id();
    let id = normalized.profile_id();
    if id == Default::default() {
        return Err(format!("ICC profile ID creation failed: {}", spec.filename).into());
    }
    for (word, value) in bytes[84..100].chunks_exact_mut(4).zip(id.ID32) {
        word.copy_from_slice(&value.to_ne_bytes());
    }
    Ok(bytes)
}

pub(crate) fn generate(directory: &Path, family: &str) -> Result<()> {
    let selected = PROFILES
        .iter()
        .filter(|spec| family == "all" || spec.family == family);
    let profiles = selected
        .map(|spec| encode(spec).map(|bytes| (spec.filename, bytes)))
        .collect::<Result<Vec<_>>>()?;
    if profiles.is_empty() {
        return Err("Choose an ICC profile family: all, aces, linear-rgb, photo-video, prepress, gray, or lab".into());
    }
    fs::create_dir_all(directory)?;
    for (name, bytes) in profiles {
        fs::write(directory.join(name), bytes)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_profiles_match_the_bundled_icc_bytes() -> Result<()> {
        let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("../public/color-profiles");
        for spec in PROFILES {
            assert_eq!(
                encode(spec)?,
                fs::read(directory.join(spec.filename))?,
                "{}",
                spec.filename
            );
        }
        Ok(())
    }
}
