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

    pub(crate) fn request(&self, route: &str, data: Option<Map<String, Value>>) -> Result<Value> {
        let url = format!("{}{route}", self.base);
        let mut response = if let Some(data) = data {
            self.client
                .post(&url)
                .header("Content-Type", "application/json")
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
        let ok = response.status().is_success();
        let value: Value =
            serde_json::from_reader(BufReader::new(response.body_mut().as_reader()))?;
        if ok {
            Ok(value)
        } else {
            Err(serde_json::to_string(&value)?.into())
        }
    }

    pub(crate) fn post_preview(&self, id: &str, body: &Value) -> Result<Vec<u8>> {
        let mut res = self
            .client
            .post(format!("{}/api/projects/{id}/paint/live", self.base))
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
        Ok(res
            .body_mut()
            .with_config()
            // The chunked response needs one extra read to observe EOF in ureq 3.3.
            // The PNG encoder checks the exact packed pixel length.
            .limit(512 * 512 * 15 + 1)
            .read_to_vec()?)
    }

    pub(crate) fn upload_png(&self, id: &str, file: File, options: &Value) -> Result<Value> {
        let mut res = self.client.post(format!("{}/api/projects/{id}/paint/assets", self.base))
            .header("Content-Type", "image/png")
            .query("options", serde_json::to_string(options)?)
            .query("receipt", "1")
            .send(file)?;
        let ok = res.status().is_success();
        let value: Value = serde_json::from_reader(BufReader::new(res.body_mut().as_reader()))?;
        if ok { Ok(value) } else { Err(value.to_string().into()) }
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
        })
    }

    pub(crate) fn matches(&self, workbench: &Workbench) -> bool {
        workbench.request("/api/health", None).is_ok_and(|health| {
            health["version"] == app_version() && health["buildId"] == self.build_id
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
