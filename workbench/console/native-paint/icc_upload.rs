//! Shared admission checks for an ICC file selected in the workbench.

pub(crate) const UPLOAD_LIMIT: usize = 24 * 1024 * 1024;
pub(crate) const HEADER_LENGTH: usize = 128;

#[cfg(not(target_arch = "wasm32"))]
pub fn prepare_profile_upload(
    input: impl std::io::Read,
    file: &std::path::Path,
) -> Result<impl serde::Serialize, Box<dyn std::error::Error>> {
    use std::io::Read;
    #[derive(serde::Serialize)]
    struct Header {
        header: Vec<u8>,
        length: u64,
    }
    crate::asset_png::decode_upload(
        input, file, UPLOAD_LIMIT as u64, "ICC 文件标识或长度无效", "ICC 配置不能超过 24 MiB",
    )?;
    let mut file = std::fs::File::open(file)?;
    let length = file.metadata()?.len();
    let mut header = vec![0; HEADER_LENGTH];
    if length < header.len() as u64 {
        return Err("ICC 文件头不完整".into());
    }
    file.read_exact(&mut header)?;
    output_mode(&header, length)?;
    Ok(Header { header, length })
}

pub(crate) fn output_mode(header: &[u8], length: u64) -> Result<&'static str, &'static str> {
    if length > UPLOAD_LIMIT as u64 {
        return Err("ICC 配置不能超过 24 MiB");
    }
    if header.len() < HEADER_LENGTH || length < 132 {
        return Err("ICC 文件头不完整");
    }
    let declared = u64::from(u32::from_be_bytes(header[..4].try_into().unwrap()));
    if &header[36..40] != b"acsp" || declared != length {
        return Err("ICC 文件标识或长度无效");
    }
    const MODE: &str = "请选择可用于 RGB、灰度、Lab 或 CMYK 输出的设备配置";
    if !matches!(&header[20..24], b"XYZ " | b"Lab ") {
        return Err(MODE);
    }
    let signature = &header[16..20];
    let not_space = |&byte: &u8| !matches!(byte, b'\t'..=b'\r' | b' ' | 0xa0);
    let start = signature.iter().position(not_space).ok_or(MODE)?;
    let end = signature.iter().rposition(not_space).ok_or(MODE)? + 1;
    ["RGB", "GRAY", "CMYK", "LAB"]
        .into_iter()
        .find(|mode| signature[start..end].eq_ignore_ascii_case(mode.as_bytes()))
        .ok_or(MODE)
}
