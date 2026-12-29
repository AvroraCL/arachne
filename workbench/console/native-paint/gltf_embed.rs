//! Turn explicitly uploaded glTF files into a self-contained GLB.

use crate::glb_binary::create_glb;
use crate::glb_writer::{glb_lengths, write_glb_header};
use crate::gltf_input::{index, parse, resolve, Source, MAX_MODEL_BYTES};
use crate::model_import::Attachment;
use base64::{
    engine::{general_purpose::GeneralPurpose, DecodePaddingMode, GeneralPurposeConfig},
    Engine,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) const TOO_LARGE: &str = "自包含 GLB 超过 2047 MiB";
const SIZE_CHANGED: &str = "glTF 缓冲区大小与描述不一致";
const INVALID_VIEW: &str = "glTF 缓冲区引用超出范围";
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &base64::alphabet::STANDARD,
    GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true),
);

#[derive(Deserialize)]
pub(crate) struct Config {
    pub(crate) input: PathBuf,
    pub(crate) out: PathBuf,
    pub(crate) attachments: Vec<Attachment>,
}

enum Data {
    File(usize),
    Inline(Vec<u8>),
}

struct Part {
    data: Data,
    length: usize,
}

impl Part {
    fn open(source: Source<'_>, config: &Config) -> Result<Self> {
        let (data, length) = match source {
            Source::File(id) => {
                let length = fs::metadata(&config.attachments[id].path)?.len();
                if length > MAX_MODEL_BYTES as u64 {
                    return Err(TOO_LARGE.into());
                }
                (Data::File(id), length as usize)
            }
            Source::Inline(uri) => {
                let bytes = BASE64
                    .decode(uri.split_once(',').unwrap().1)
                    .map_err(|_| "glTF 内嵌数据格式无效")?;
                let length = bytes.len();
                (Data::Inline(bytes), length)
            }
        };
        Ok(Self { data, length })
    }

    fn image_mime(&self, config: &Config) -> Result<&'static str> {
        let mut prefix = [0; 12];
        let prefix = &mut prefix[..self.length.min(12)];
        match &self.data {
            Data::File(id) => File::open(&config.attachments[*id].path)?.read_exact(prefix)?,
            Data::Inline(data) => prefix.copy_from_slice(&data[..prefix.len()]),
        }
        if prefix.starts_with(b"\x89PNG\x0d\x0a\x1a\x0a") {
            Ok("image/png")
        } else if prefix.starts_with(b"\xff\xd8\xff") {
            Ok("image/jpeg")
        } else if prefix.len() == 12 && prefix.starts_with(b"RIFF") && &prefix[8..] == b"WEBP" {
            Ok("image/webp")
        } else {
            Err("glTF 图像须为 PNG、JPEG 或 WebP".into())
        }
    }
}

#[derive(Default)]
struct Binary {
    parts: Vec<Part>,
    length: usize,
}

impl Binary {
    fn append(&mut self, part: Part) -> Result<usize> {
        let offset = self.length;
        self.length += part.length.next_multiple_of(4);
        if self.length > MAX_MODEL_BYTES {
            return Err(TOO_LARGE.into());
        }
        self.parts.push(part);
        Ok(offset)
    }

    fn write(self, config: &Config, output: &mut impl Write) -> Result<()> {
        for part in self.parts {
            match part.data {
                Data::File(id) => {
                    let file = File::open(&config.attachments[id].path)?;
                    let expected = part.length as u64;
                    // One extra byte also catches growth since Part::open.
                    if io::copy(&mut file.take(expected + 1), output)? != expected {
                        return Err(SIZE_CHANGED.into());
                    }
                }
                Data::Inline(bytes) => output.write_all(&bytes)?,
            }
            output.write_all(&[0; 3][..(4 - part.length % 4) % 4])?;
        }
        Ok(())
    }
}

pub fn embed_gltf(config: &Path) -> Result<()> {
    embed(serde_json::from_slice(&fs::read(config)?)?)
}

pub(crate) fn embed(config: Config) -> Result<()> {
    let mut model = parse(&fs::read(&config.input)?, false)?;
    let sources = resolve(
        &model,
        config.attachments.iter().map(|file| file.name.as_str()),
    )?;
    let mut binary = Binary::default();
    let mut buffers = Vec::with_capacity(sources.buffers.len());
    for (entry, source) in model["buffers"]
        .as_array()
        .unwrap()
        .iter()
        .zip(sources.buffers)
    {
        let length = index(&entry["byteLength"])
            .filter(|&n| n > 0)
            .ok_or(SIZE_CHANGED)?;
        let part = Part::open(source, &config)?;
        if length != part.length {
            return Err(SIZE_CHANGED.into());
        }
        buffers.push((binary.append(part)?, length));
    }

    let first_image_view = model["bufferViews"].as_array().unwrap().len();
    let mut image_views = Vec::new();
    let mut embedded = HashMap::new();
    let mut images = Vec::new();
    for source in sources.images {
        let Some(source) = source else {
            images.push(None);
            continue;
        };
        let reference = if let Some(&reference) = embedded.get(&source) {
            reference
        } else {
            let part = Part::open(source, &config)?;
            let mime = part.image_mime(&config)?;
            let length = part.length;
            let offset = binary.append(part)?;
            let reference = (first_image_view + image_views.len(), mime);
            image_views.push(json!({"buffer":0,"byteOffset":offset,"byteLength":length}));
            embedded.insert(source, reference);
            reference
        };
        images.push(Some(reference));
    }

    let views = model["bufferViews"].as_array_mut().unwrap();
    for view in views.iter_mut() {
        let (start, length) = *index(&view["buffer"])
            .and_then(|id| buffers.get(id))
            .ok_or(INVALID_VIEW)?;
        let offset = if view["byteOffset"].is_null() {
            0
        } else {
            index(&view["byteOffset"]).ok_or(INVALID_VIEW)?
        };
        let view_length = index(&view["byteLength"])
            .filter(|&n| n > 0)
            .ok_or(INVALID_VIEW)?;
        if offset
            .checked_add(view_length)
            .is_none_or(|end| end > length)
        {
            return Err(INVALID_VIEW.into());
        }
        if ["EXT_meshopt_compression", "KHR_meshopt_compression"]
            .iter()
            .any(|key| view["extensions"][key].is_object())
        {
            return Err("请先解压 glTF 的 Meshopt 网格".into());
        }
        view["buffer"] = json!(0);
        view["byteOffset"] = json!(start + offset);
    }
    views.extend(image_views);
    if let Some(entries) = model.get_mut("images").and_then(Value::as_array_mut) {
        for (entry, reference) in entries.iter_mut().zip(images) {
            let Some((view, mime)) = reference else {
                continue;
            };
            if !entry["mimeType"].is_null() && entry["mimeType"].as_str() != Some(mime) {
                return Err("glTF 图像格式与描述不一致".into());
            }
            entry.as_object_mut().unwrap().remove("uri");
            entry["bufferView"] = json!(view);
            entry["mimeType"] = json!(mime);
        }
    }
    model["buffers"] = json!([{"byteLength":binary.length}]);
    let metadata = serde_json::to_vec(&model)?;
    let lengths = glb_lengths(&metadata, binary.length)?;
    if lengths.1 as usize > MAX_MODEL_BYTES {
        return Err(TOO_LARGE.into());
    }
    create_glb(&config.out, |file| {
        let mut output = BufWriter::new(file);
        write_glb_header(&mut output, &metadata, binary.length, lengths)?;
        binary.write(&config, &mut output)?;
        output.flush()?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changed_sidecars_leave_no_partial_glb_and_preserve_existing_files() {
        let dir = std::env::temp_dir().join(format!("arachne-gltf-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("mesh.bin");
        let config = Config {
            input: dir.join("scene.gltf"),
            out: dir.join("scene.glb"),
            attachments: vec![Attachment { name: "mesh.bin".into(), path: path.clone() }],
        };
        for bytes in [b"ab".as_slice(), b"abcd"] {
            fs::write(&path, b"abc").unwrap();
            let mut binary = Binary::default();
            binary.append(Part::open(Source::File(0), &config).unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            let result = create_glb(&config.out, |mut file| {
                file.write_all(b"glTF")?;
                binary.write(&config, &mut file)
            });
            assert_eq!(result.unwrap_err().to_string(), SIZE_CHANGED);
            assert!(!config.out.exists());
        }
        fs::write(&config.out, b"original").unwrap();
        let result = create_glb(&config.out, |_| -> io::Result<()> { panic!("must not overwrite") });
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&config.out).unwrap(), b"original");
        fs::remove_dir_all(dir).unwrap();
    }
}
