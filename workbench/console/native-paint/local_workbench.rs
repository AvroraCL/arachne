//! Shared loopback client and release credentials for native desktop entry points.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    env,
    error::Error,
    fs::{self, File},
    io::{BufReader, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use ureq::{http::Uri, Agent};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

pub(crate) struct Workbench {
    pub(crate) base: String,
    client: Agent,
}

impl Workbench {
    pub(crate) fn new(port: u16) -> Result<Self> {
        if port < 1024 {
            return Err("无效的本机端口".into());
        }
        let config = Agent::config_builder()
            .proxy(None)
            .max_redirects(0)
            .http_status_as_error(false)
            .build();
        Ok(Self {
            base: format!("http://127.0.0.1:{port}"),
            client: config.into(),
        })
    }

    fn send_json(&self, route: &str, data: Option<Map<String, Value>>) -> Result<ureq::Body> {
        let url = format!("{}{route}", self.base);
        let mut response = if let Some(data) = data {
            let request = self.client.post(&url);
            let request = if route.ends_with("/delivery/plan") {
                request.header("Origin", self.base.as_str()).header("X-Arachne-Panel", "wt-skin")
            } else if route.ends_with("/manage") || route == "/api/plugins/agent" || route == "/api/desktop-settings" ||
                (route.ends_with("/paint/export-glb") && data.get("confirmed") == Some(&Value::Bool(true))) {
                request.header("Origin", self.base.as_str())
            } else { request };
            request
                .header("Content-Type", "application/json")
                // Distinguish CLI edits from workbench clicks for optional view following.
                // This is a presentation hint, never an authorization credential.
                .header("X-Arachne-Client", env!("CARGO_PKG_NAME"))
                .send(serde_json::to_vec(&data)?.as_slice())?
        } else {
            let request = self.client.get(&url);
            if route == "/api/health" {
                request
                    .config()
                    .timeout_global(Some(Duration::from_secs(2)))
                    .build()
                    .call()?
            } else {
                request.call()?
            }
        };
        if response.status().is_success() {
            return Ok(response.into_body());
        }
        let error: Value = serde_json::from_reader(BufReader::new(response.body_mut().as_reader()))?;
        Err(serde_json::to_string(&error)?.into())
    }

    pub(crate) fn request(&self, route: &str, data: Option<Map<String, Value>>) -> Result<Value> {
        let mut body = self.send_json(route, data)?;
        Ok(serde_json::from_reader(BufReader::new(body.as_reader()))?)
    }

    pub(crate) fn project_json(&self, id: &str) -> Result<Box<serde_json::value::RawValue>> {
        let mut body = self.send_json(&format!("/api/projects/{id}"), None)?;
        let mut json = String::new();
        std::io::Read::read_to_string(&mut body.as_reader(), &mut json)?;
        Ok(serde_json::value::RawValue::from_string(json)?)
    }

    #[allow(dead_code)]
    pub(crate) fn image_png_to(&self, id: &str, body: &Value, out: &mut impl Write) -> Result<u64> {
        let mut res = self.client.post(format!("{}/api/projects/{id}/paint/image-export",self.base))
            .header("Content-Type", "application/json")
            .send(serde_json::to_vec(body)?.as_slice())?;
        match res.status().as_u16() {
            200 => {}
            204 => return Err("工程修订已变化，请重新导出".into()),
            _ => return Err(format!("PNG 导出失败（{}）{}",res.status(),res.body_mut().read_to_string()?).into()),
        }
        let kind = res.headers().get("Content-Type").and_then(|v| v.to_str().ok());
        if kind != Some("image/png") {
            return Err("没有收到 PNG 图像".into());
        }
        let length = res.body().content_length().ok_or("缺少 PNG 文件长度")?;
        arachne_paint::asset_png::copy_export_png(res.body_mut().as_reader(), length, out)
    }

    #[allow(dead_code)]
    pub(crate) fn image_layered_to(&self, id: &str, body: &Value, out: &mut impl Write) -> Result<(u64, String, usize)> {
        use std::io::Read;
        let (mime, signature) = match body["format"].as_str() {
            Some("psd") => ("image/vnd.adobe.photoshop", b"8BPS\0\x01".as_slice()),
            Some("ora") => ("image/openraster", b"PK\x03\x04".as_slice()),
            _ => return Err("分层图像格式无效".into()),
        };
        let mut res = self.client.post(format!("{}/api/projects/{id}/paint/image-layered-export", self.base))
            .header("Content-Type", "application/json")
            .send(serde_json::to_vec(body)?.as_slice())?;
        match res.status().as_u16() {
            200 => {}
            204 => return Err("工程修订已变化，请重新导出".into()),
            _ => return Err(format!("分层导出失败（{}）{}", res.status(), res.body_mut().read_to_string()?).into()),
        }
        let kind = res.headers().get("Content-Type").and_then(|v| v.to_str().ok());
        if kind != Some(mime) {
            return Err("分层文件类型与请求不符".into());
        }
        // Older workbenches silently ignore unknown JSON fields and always
        // deliver sRGB. Never publish that file as an original-profile copy.
        let tag = res.headers().get("X-Paint-Color-Space").and_then(|v| v.to_str().ok());
        if body["colorSpace"] == "document" && tag.is_none() {
            return Err("当前工作台不能保留画板颜色配置，请先更新".into());
        }
        let space = tag.unwrap_or("srgb").to_owned();
        let kept = res.headers().get("X-Paint-Kept-Placed")
            .and_then(|v| v.to_str().ok()?.parse::<usize>().ok()).unwrap_or(0);
        if body["keepPlaced"] == true && kept == 0 {
            return Err("当前工作台不能保留原尺寸图层，请先更新".into());
        }
        let length = res.body().content_length().ok_or("缺少分层文件长度")?;
        let mut reader = res.body_mut().as_reader().take(length);
        let mut magic = [0; 6];
        let prefix = &mut magic[..signature.len()];
        reader.read_exact(prefix)?;
        if prefix != signature {
            return Err("分层文件头无效".into());
        }
        out.write_all(prefix)?;
        if prefix.len() as u64 + std::io::copy(&mut reader, out)? != length {
            return Err("分层文件传输不完整".into());
        }
        Ok((length, space, kept))
    }

    pub(crate) fn stream_material<T>(
        &self, id: &str, route: &str, body: &Value,
        consume: impl FnOnce(&mut dyn std::io::Read) -> Result<T>,
    ) -> Result<T> {
        let mut res = self
            .client
            .post(format!("{}/api/projects/{id}/paint/{route}", self.base))
            .header("Content-Type", "application/json")
            .send(serde_json::to_vec(body)?.as_slice())?;
        if res.status().as_u16() != 200 {
            return Err(format!(
                "预览失败（{}）{}",
                res.status(),
                res.body_mut().read_to_string()?
            )
            .into());
        }
        consume(&mut res.body_mut().as_reader())
    }

    pub(crate) fn post_preview(&self, id: &str, body: &Value) -> Result<Vec<u8>> {
        // An older desktop must reject this request instead of returning
        // the unmodified texture as if it were a draft.
        let route = if body.get("operations").is_some() {
            "draw-preview"
        } else {
            "live"
        };
        let side = match body["resolution"].as_u64() {
            Some(n) if usize::try_from(n).is_ok_and(|side|
                arachne_paint::material_resolution::PREVIEW_SIDES.contains(&side)) => n,
            None if route == "draw-preview" => 512,
            _ => return Err("预览分辨率无效".into()),
        };
        self.stream_material(id, route, body, |stream| {
            use std::io::Read;
            let mut bytes = Vec::with_capacity((side * side * 15 + 1) as usize);
            stream.take(side * side * 15 + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > side * side * 15 {
                return Err("贴图数据超长".into());
            }
            Ok(bytes)
        })
    }

    pub(crate) fn upload_png(&self, id: &str, file: File, options: &Value) -> Result<Value> {
        self.upload_paint_file(id, "assets", "image/png", file, options)
    }

    #[allow(dead_code)]
    pub(crate) fn upload_layered(&self, id: &str, file: File, options: &Value) -> Result<Value> {
        self.upload_paint_file(id, "image-layered", "application/octet-stream", file, options)
    }

    fn upload_paint_file(&self, id: &str, route: &str, mime: &str, file: File, options: &Value) -> Result<Value> {
        let mut res = self.client.post(format!("{}/api/projects/{id}/paint/{route}", self.base))
            .header("Content-Type", mime)
            .header("Content-Length", file.metadata()?.len().to_string())
            .header("X-Arachne-Client", env!("CARGO_PKG_NAME"))
            .query("options", serde_json::to_string(options)?)
            .query("receipt", "1")
            .send(file)?;
        let ok = res.status().is_success();
        let value: Value = serde_json::from_reader(BufReader::new(res.body_mut().as_reader()))?;
        if ok { Ok(value) } else { Err(value.to_string().into()) }
    }

    pub(crate) fn upload_mmd(&self, boundary: &str, body: impl std::io::Read + 'static, physics: bool, frames: Option<u32>) -> Result<Value> {
        let mut request = self.client.post(format!("{}/api/projects/mmd", self.base))
            .header("Content-Type", format!("multipart/form-data; boundary={boundary}"))
            .header("X-Arachne-MMD", "1")
            .query("physics", if physics { "1" } else { "0" });
        if let Some(n) = frames {
            request = request.query("frames", n.to_string());
        }
        let mut res = request.send(ureq::SendBody::from_owned_reader(body))?;
        let ok = res.status().is_success();
        let value: Value = serde_json::from_reader(res.body_mut().as_reader())?;
        if ok { Ok(value) } else { Err(value.to_string().into()) }
    }

    pub(crate) fn upload_model(&self, format: &str, query: &[(&str, &str)], mime: &str,
        body: impl std::io::Read + 'static) -> Result<Value> {
        let mut request = self.client.post(format!("{}/api/projects/{format}-import", self.base))
            .header("Content-Type", mime)
            .header("X-Arachne-Client", env!("CARGO_PKG_NAME"));
        for &(key, value) in query { request = request.query(key, value); }
        let mut res = request.send(ureq::SendBody::from_owned_reader(body))?;
        let ok = res.status().is_success();
        let value: Value = serde_json::from_reader(res.body_mut().as_reader())?;
        if ok { Ok(value) } else { Err(value["error"].as_str().unwrap_or("模型导入失败").to_owned().into()) }
    }

    pub(crate) fn upload_zip(&self, input:&Path)->Result<Value>{
        let mut res=self.client.post(format!("{}/api/projects/paint-import",self.base))
            .header("Content-Type","application/zip").send(File::open(input)?)?;
        let ok=res.status().is_success();
        let value:Value=serde_json::from_reader(res.body_mut().as_reader())?;
        if ok {Ok(value)} else {Err(value.to_string().into())}
    }

    pub(crate) fn post(&self, route: &str, data: Map<String, Value>) -> Result<Value> {
        self.request(route, Some(data))
    }

    pub(crate) fn stream_file<T>(
        &self,
        route: &str,
        consume: impl FnOnce(&mut dyn std::io::Read) -> Result<T>,
    ) -> Result<T> {
        let mut res = self.client.get(format!("{}{route}", self.base)).call()?;
        if !res.status().is_success() {
            return Err(format!("下载失败（{}）", res.status()).into());
        }
        consume(&mut res.body_mut().as_reader())
    }

    pub(crate) fn get_bytes(&self, route: &str, limit: u64) -> Result<Vec<u8>> {
        let mut res = self.client.get(format!("{}{route}", self.base)).call()?;
        if !res.status().is_success() {
            return Err(format!("下载失败（{}）{}", res.status(), res.body_mut().read_to_string()?).into());
        }
        Ok(res.body_mut().with_config().limit(limit).read_to_vec()?)
    }
}

pub(crate) fn app_version() -> &'static str {
    include_str!("../public/app-version.mjs")
        .lines()
        .find_map(|line| {
            line.strip_prefix("export const APP_VERSION='")?
                .strip_suffix("';")
        })
        .expect("APP_VERSION missing")
}

pub(crate) fn read_json(file: &Path) -> Result<Value> {
    Ok(serde_json::from_reader(BufReader::new(File::open(file)?))?)
}

pub(crate) fn user_root() -> Result<PathBuf> {
    if let Some(root) = env::var_os("ARACHNE_USER_DATA_DIR").filter(|root| !root.is_empty()) {
        return Ok(env::current_dir()?.join(root));
    }
    let home = || env::home_dir().ok_or("无法定位本机用户目录");
    if cfg!(windows) {
        let local = match env::var_os("LOCALAPPDATA").filter(|root| !root.is_empty()) {
            Some(local) => PathBuf::from(local),
            None => home()?.join("AppData/Local"),
        };
        Ok(local.join("Arachne/Workbench"))
    } else if cfg!(target_os = "linux") {
        let data = match env::var_os("XDG_DATA_HOME").map(PathBuf::from) {
            Some(dir) if dir.is_absolute() => dir,
            _ => home()?.join(".local/share"),
        };
        Ok(data.join("arachne"))
    } else {
        Ok(home()?.join("Library/Application Support/Arachne/Public Workbench"))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Build {
    version: String,
    build_id: String,
}

pub(crate) struct Release {
    pub(crate) console: PathBuf,
    pub(crate) resources: PathBuf,
    pub(crate) build_id: String,
    pub(crate) version: String,
}

impl Release {
    pub(crate) fn locate() -> Result<Self> {
        // The bundled executable lives at resources/workspace/workbench/console.
        let exe = env::current_exe()?;
        let console = exe.parent().ok_or("找不到工作台目录")?;
        let resources = exe.ancestors().nth(4).ok_or("找不到应用资源目录")?;
        let build: Build = serde_json::from_reader(BufReader::new(File::open(
            resources.join("build-info.json"),
        )?))?;
        if build.version != app_version() || Uuid::parse_str(&build.build_id).is_err() {
            return Err("应用构建标识无效，请重新解压完整发布包".into());
        }
        Ok(Self {
            console: console.to_owned(),
            resources: resources.to_owned(),
            build_id: build.build_id,
            version: build.version,
        })
    }

    pub(crate) fn matches(&self, workbench: &Workbench) -> bool {
        workbench.request("/api/health", None).is_ok_and(|health| {
            health["version"] == self.version && health["buildId"] == self.build_id
        })
    }
}

impl Workbench {
    pub(crate) fn from_url(address: &str) -> Result<Self> {
        let url: Uri = address.parse()?;
        if url.scheme_str() != Some("http") || url.host() != Some("127.0.0.1") {
            return Err("无效的本机工作台地址".into());
        }
        Self::new(url.port_u16().ok_or("无效的本机工作台地址")?)
    }
}

pub(crate) fn write_json(file: &Path, content: &impl Serialize) -> Result<()> {
    let temporary = file.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let mut target = File::create_new(&temporary)?;
    let result = (|| -> Result<()> {
        serde_json::to_writer_pretty(&mut target, content)?;
        target.write_all(b"\n")?;
        drop(target);
        fs::rename(&temporary, file)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

// The trust anchor and the bootstrap always come from the original installation.
// Never import the candidate's JavaScript to decide whether it is trusted.
pub(crate) fn host_node(resources: &Path) -> PathBuf {
    if cfg!(windows) {
        resources.with_file_name("Arachne.exe")
    } else {
        resources.join("runtime/node/bin/node")
    }
}

pub(crate) fn update_action(resources: &Path, action: &str) -> Result<Option<Release>> {
    let home = user_root()?.join("updates");
    if !home.exists() {
        return Ok(None);
    }
    let build = read_json(&resources.join("build-info.json"))?;
    let id = build["buildId"].as_str().ok_or("缺少安装标识")?;
    Uuid::parse_str(id)?;
    let dir = home.join(id);
    if !dir.join("state.json").is_file() {
        return Ok(None);
    }
    let mut cmd = std::process::Command::new(host_node(resources));
    cmd.current_dir(resources.join("workspace/workbench/console"))
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .args(["update-boot.mjs", action])
        .arg(&dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.env("ELECTRON_RUN_AS_NODE", "1")
            .creation_flags(0x08000000);
    }
    let out = cmd.output()?;
    if !out.status.success() {
        return Err("更新验证失败，未加载外部组件".into());
    }
    let slot: Option<Build> = serde_json::from_slice(&out.stdout)?;
    let Some(slot) = slot else { return Ok(None) };
    let uuid = Uuid::parse_str(&slot.build_id)?;
    Ok(Some(Release {
        console: dir
            .join("slots")
            .join(uuid.to_string())
            .join("workspace/workbench/console"),
        resources: resources.to_owned(),
        build_id: slot.build_id,
        version: slot.version,
    }))
}
