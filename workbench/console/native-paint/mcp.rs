//! Arachne's stdio MCP server and client for the running loopback workbench.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    env,
    error::Error,
    ffi::OsString,
    fs::File,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use ureq::{http::Uri, Agent};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn Error>>;
type Object = Map<String, Value>;

const PROTOCOLS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const PNG_LIMIT: u64 = 24 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    tools: Vec<Tool>,
    material_nodes: Value,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Tool {
    name: String,
    description: String,
    input_schema: Value,
    #[serde(skip_serializing)]
    write: bool,
}

struct Workbench {
    base: String,
    client: Agent,
}

impl Workbench {
    fn new(port: u16) -> Result<Self> {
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

    fn request(&self, route: &str, data: Option<Object>) -> Result<Value> {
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
        let value: Value = serde_json::from_reader(BufReader::new(response.body_mut().as_reader()))?;
        if ok {
            Ok(value)
        } else {
            Err(serde_json::to_string(&value)?.into())
        }
    }

    fn post(&self, route: &str, data: Object) -> Result<Value> {
        self.request(route, Some(data))
    }
}

fn app_version() -> &'static str {
    include_str!("../public/app-version.mjs")
        .lines()
        .find_map(|line| {
            line.strip_prefix("export const APP_VERSION='")?
                .strip_suffix("';")
        })
        .expect("APP_VERSION missing")
}

fn read_json(file: &Path) -> Result<Value> {
    Ok(serde_json::from_reader(BufReader::new(File::open(file)?))?)
}

fn user_root() -> Result<PathBuf> {
    if let Some(root) = env::var_os("ARACHNE_USER_DATA_DIR").filter(|root| !root.is_empty()) {
        return Ok(root.into());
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

fn release_workbench() -> Result<Workbench> {
    let state = read_json(&user_root()?.join("current-server.json"))?;
    let url: Uri = state["url"]
        .as_str()
        .ok_or("无效的本机工作台地址")?
        .parse()?;
    if url.scheme_str() != Some("http") || url.host() != Some("127.0.0.1") {
        return Err("无效的本机工作台地址".into());
    }
    let workbench = Workbench::new(url.port_u16().ok_or("无效的本机工作台地址")?)?;
    // The bundled executable lives at resources/workspace/workbench/console.
    let exe = env::current_exe()?;
    let resources = exe.ancestors().nth(4).ok_or("找不到应用资源目录")?;
    let build = read_json(&resources.join("build-info.json"))?;
    if build["version"] != app_version()
        || build["buildId"]
            .as_str()
            .is_none_or(|id| Uuid::parse_str(id).is_err())
    {
        return Err("应用构建标识无效".into());
    }
    let health = workbench.request("/api/health", None)?;
    if health["version"] != app_version() || health["buildId"] != build["buildId"] {
        return Err("运行中的工作台与 MCP 构建不一致".into());
    }
    Ok(workbench)
}

fn component<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key]
        .as_str()
        .filter(|id| {
            (1..=100).contains(&id.len())
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
        .ok_or_else(|| "无效的工程或任务 ID".into())
}

fn fields(args: &Value, keys: &[&str]) -> Object {
    keys.iter()
        .filter_map(|&key| args.get(key).map(|value| (key.to_owned(), value.clone())))
        .collect()
}

fn request_id(args: &Value) -> Value {
    args.get("requestId")
        .filter(|id| !id.is_null())
        .cloned()
        .unwrap_or_else(|| json!(Uuid::new_v4().to_string()))
}

fn png_upload(args: &Value) -> Result<Object> {
    let file = Path::new(args["file"].as_str().unwrap_or_default());
    if !file.is_absolute()
        || file
            .extension()
            .and_then(|value| value.to_str())
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("png"))
    {
        return Err("请提供 PNG 的本机绝对路径".into());
    }
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() > PNG_LIMIT {
        return Err("PNG 文件无效或超过 24 MiB".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    File::open(file)?
        .take(PNG_LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > PNG_LIMIT {
        return Err("PNG 文件无效或超过 24 MiB".into());
    }
    let mut body = fields(args, &["revision", "placement", "nodeId", "materialId"]);
    let name = args["name"].as_str().filter(|value| !value.is_empty());
    body.insert(
        "name".into(),
        json!(name.unwrap_or_else(|| {
            Path::new(args["file"].as_str().unwrap_or_default())
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("PNG")
        })),
    );
    body.insert("data".into(), json!(STANDARD.encode(bytes)));
    Ok(body)
}

struct Session {
    workbench: Workbench,
    catalog: Catalog,
    initialized: bool,
    writable: bool,
}

impl Session {
    fn call(&self, name: &str, args: &Value) -> Result<Value> {
        let tool = self
            .catalog
            .tools
            .iter()
            .find(|tool| tool.name == name)
            .ok_or("未知制作工具")?;
        if tool.write && !self.writable {
            return Err("MCP 以只读模式启动".into());
        }
        let post = |route: &str, body| self.workbench.post(route, body);
        let get = |route: &str| self.workbench.request(route, None);
        match name {
            "paint_material_nodes" => return Ok(self.catalog.material_nodes.clone()),
            "paint_projects" => return get("/api/projects"),
            "paint_render_devices" => return get("/api/cycles-devices"),
            "paint_personal_list" => return get("/api/personal-library"),
            "paint_personal_save" => {
                let mut body = fields(args, &["kind"]);
                body.insert("projectId".into(), json!(component(args, "projectId")?));
                body.insert("resourceId".into(), json!(component(args, "resourceId")?));
                remap(&mut body, args, "revision", "projectRevision");
                remap(&mut body, args, "personalRevision", "revision");
                return post("/api/personal-library/save", body);
            }
            "paint_personal_rename" | "paint_personal_remove" => {
                let mut body = Object::new();
                let operation = if name == "paint_personal_rename" {
                    remap(&mut body, args, "name", "name");
                    "rename"
                } else {
                    "remove"
                };
                remap(&mut body, args, "personalRevision", "revision");
                body.insert("id".into(), json!(component(args, "resourceId")?));
                return post(&format!("/api/personal-library/{operation}"), body);
            }
            "paint_create" => {
                let mut body = fields(args, &["name", "sourceProjectId", "modelTemplate"]);
                body.insert("workflowType".into(), json!("pbr_paint"));
                return post("/api/projects", body);
            }
            _ => (),
        }

        let root = format!("/api/projects/{}", component(args, "projectId")?);
        let paint = format!("{root}/paint");
        match name {
            "paint_get" => return get(&paint),
            "paint_history" => return get(&format!("{paint}/history")),
            "paint_render_objects" => return get(&format!("{paint}/render-objects")),
            "paint_job" => return get(&format!("{root}/jobs/{}", component(args, "jobId")?)),
            "paint_import_png" => return post(&format!("{paint}/assets"), png_upload(args)?),
            _ => (),
        }
        let mut body = fields(args, &["revision"]);
        let operation = match name {
            "paint_personal_import" => {
                remap(&mut body, args, "personalRevision", "libraryRevision");
                body.insert("id".into(), json!(component(args, "resourceId")?));
                "library-import"
            }
            "paint_render" => {
                body.extend(fields(
                    args,
                    &["settings", "useProjectCamera", "useProjectPreset"],
                ));
                body.insert("requestId".into(), request_id(args));
                "render"
            }
            "paint_render_batch" => {
                body.extend(fields(args, &["settings", "bookmarkIds"]));
                body.insert("requestId".into(), request_id(args));
                "render-batch"
            }
            "paint_render_cancel" | "paint_render_retry" => {
                body.insert("jobId".into(), json!(component(args, "jobId")?));
                if name == "paint_render_retry" {
                    body.insert("requestId".into(), request_id(args));
                    "render-retry"
                } else {
                    "render-cancel"
                }
            }
            "paint_edit" => {
                body.extend(fields(args, &["operations"]));
                "commands"
            }
            "paint_text" => {
                body.extend(fields(args, &["text", "placement", "layerId"]));
                "text"
            }
            "paint_preview" | "paint_undo" | "paint_redo" => {
                if name != "paint_preview" {
                    body.extend(fields(args, &["steps"]));
                }
                body.insert("requestId".into(), json!(Uuid::new_v4().to_string()));
                &name["paint_".len()..]
            }
            _ => return Err("未知制作工具".into()),
        };
        post(&format!("{paint}/{operation}"), body)
    }

    fn dispatch(&mut self, request: Value) -> Option<Value> {
        let id = request.get("id")?;
        let params = &request["params"];
        let result = match request["method"].as_str() {
            Some("initialize") => {
                self.initialized = true;
                let version = params["protocolVersion"].as_str();
                let version = version
                    .filter(|version| PROTOCOLS.contains(version))
                    .unwrap_or(PROTOCOLS[0]);
                json!({"protocolVersion":version,"capabilities":{"tools":{}},
                    "serverInfo":{"name":"arachne-web-paint","version":app_version()}})
            }
            Some("ping") => json!({}),
            Some("tools/list") if self.initialized => json!({"tools":self.catalog.tools}),
            Some("tools/call") if self.initialized => {
                let name = params["name"].as_str().unwrap_or_default();
                match self.call(name, &params["arguments"]) {
                    Ok(value) => {
                        json!({"content":[{"type":"text","text":serde_json::to_string(&value).ok()?}]})
                    }
                    Err(error) => {
                        json!({"isError":true,"content":[{"type":"text","text":error.to_string()}]})
                    }
                }
            }
            _ if self.initialized => return Some(rpc_error(id, -32601, "Method not found")),
            _ => return Some(rpc_error(id, -32002, "Server not initialized")),
        };
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
}

fn remap(body: &mut Object, args: &Value, from: &str, to: &str) {
    if let Some(value) = args.get(from) {
        body.insert(to.to_owned(), value.clone());
    }
}

fn rpc_error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

pub(crate) fn run(installed: bool, args: &[OsString]) -> Result<()> {
    let workbench = if installed {
        release_workbench().map_err(|error| format!("请先启动阿拉克涅工作台。{error}"))?
    } else {
        let port = env::var("ARACHNE_PORT")
            .ok()
            .filter(|port| !port.is_empty());
        let port = port
            .as_deref()
            .unwrap_or("8766")
            .parse()
            .map_err(|_| "无效的本机端口")?;
        Workbench::new(port)?
    };
    let mut session = Session {
        workbench,
        writable: args.iter().any(|arg| arg == "--write"),
        catalog: serde_json::from_str(include_str!("mcp/catalog.json"))?,
        initialized: false,
    };
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let reply = match serde_json::from_str::<Value>(&line?) {
            Ok(request) if !request.is_null() => session.dispatch(request),
            _ => Some(rpc_error(&Value::Null, -32700, "Parse error")),
        };
        if let Some(reply) = reply {
            serde_json::to_writer(&mut output, &reply)?;
            output.write_all(b"\n")?;
            output.flush()?;
        }
    }
    Ok(())
}
