//! Read each viewport command once and determine which Blender properties must change.
use crate::blender_json::{equal_value, return_plan};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct State {
    scene: [Value; 3],
    revision: u64,
    quality: String,
    settings: Value,
    hidden_objects: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Command {
    sequence: u64,
    config: SceneInputs,
    revision: u64,
    quality: String,
    settings: Value,
    hidden_objects: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SceneInputs {
    source: Source,
    render_lighting: Option<Value>,
    render_appearance: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    review_source: String,
}

impl Command {
    fn state(self) -> State {
        State {
            scene: [
                Value::String(self.config.source.review_source),
                self.config.render_lighting.unwrap_or(Value::Null),
                self.config.render_appearance.unwrap_or(Value::Null),
            ],
            revision: self.revision,
            quality: self.quality,
            settings: self.settings,
            hidden_objects: self.hidden_objects,
        }
    }
}

#[derive(PartialEq)]
struct Stamp {
    modified: SystemTime,
    size: u64,
    #[cfg(unix)]
    inode: u64,
}

impl Stamp {
    fn read(metadata: &Metadata) -> io::Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Ok(Self {
            modified: metadata.modified()?,
            size: metadata.len(),
            #[cfg(unix)]
            inode: metadata.ino(),
        })
    }
}

pub(crate) struct CommandInbox {
    path: PathBuf,
    stamp: Option<Stamp>,
    sequence: u64,
    previous: Option<State>,
}

impl CommandInbox {
    pub(crate) fn new(folder: &Path) -> Self {
        Self {
            path: folder.join("command.json"),
            stamp: None,
            sequence: 0,
            previous: None,
        }
    }

    fn poll(&mut self, has_device: bool, exists: &mut bool) -> Result<Option<Vec<u8>>> {
        *exists = false;
        let meta = match fs::metadata(&self.path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        *exists = true;
        if self.stamp.as_ref() == Some(&Stamp::read(&meta)?) {
            return Ok(None);
        }
        // Use metadata from the opened file so a concurrent rename does not
        // pair the contents of the new command with the previous file's stamp.
        let mut file = File::open(&self.path)?;
        let stamp = Stamp::read(&file.metadata()?)?;
        if self.stamp.as_ref() == Some(&stamp) {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        let command: Command = serde_json::from_slice(&bytes)?;
        self.stamp = Some(stamp);
        if command.sequence <= self.sequence {
            return Ok(None);
        }
        let sequence = command.sequence;
        let state = command.state();
        let plan = plan(self.previous.as_ref(), &state, has_device);
        // The adapter still needs the complete Blender command. Reuse its
        // original bytes rather than serializing material and asset data twice.
        let mut output = Vec::with_capacity(bytes.len() + 256);
        output.extend_from_slice(b"{\"plan\":");
        serde_json::to_writer(&mut output, &plan)?;
        output.extend_from_slice(b",\"command\":");
        output.extend_from_slice(&bytes);
        output.push(b'}');
        self.sequence = sequence;
        self.previous = Some(state);
        Ok(Some(output))
    }

    pub(crate) fn ffi_poll(
        &mut self,
        has_device: bool,
        exists: &mut bool,
        size: &mut usize,
    ) -> *mut u8 {
        let output = match self.poll(has_device, exists) {
            Ok(Some(bytes)) => Ok(bytes),
            Ok(None) => {
                *size = 0;
                return std::ptr::null_mut();
            }
            Err(error) => serde_json::to_vec(&serde_json::json!({"error": error.to_string()})),
        };
        return_plan(Ok(output), size)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Plan {
    pub(crate) reload_scene: bool,
    pub(crate) update_material: bool,
    pub(crate) update_visibility: bool,
    pub(crate) update_settings: bool,
    pub(crate) choose_device: bool,
    pub(crate) configure_camera: bool,
    pub(crate) update_pose: bool,
    pub(crate) update_ortho: bool,
    pub(crate) fit_border: bool,
    pub(crate) skip_capture: bool,
}

fn fixed_fields(value: &Value) -> impl Iterator<Item = (&String, &Value)> {
    value
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(key, _)| !matches!(key.as_str(), "camera" | "width" | "height"))
}

fn changed_settings(before: &Value, after: &Value) -> bool {
    fixed_fields(before).count() != fixed_fields(after).count()
        || fixed_fields(after)
            .any(|(key, value)| before.get(key).is_none_or(|old| !equal_value(old, value)))
}

fn plan(previous: Option<&State>, current: &State, has_device: bool) -> Plan {
    let reload_scene = previous.is_none_or(|old| {
        old.scene
            .iter()
            .zip(&current.scene)
            .any(|(a, b)| !equal_value(a, b))
    });
    let previous = previous.filter(|_| !reload_scene);
    let changed_revision = previous.is_none_or(|old| old.revision != current.revision);
    let update_material =
        changed_revision || previous.is_none_or(|old| old.quality != current.quality);
    let update_visibility =
        update_material || previous.is_none_or(|old| old.hidden_objects != current.hidden_objects);
    let before = previous.map_or(&Value::Null, |old| &old.settings);
    let after = &current.settings;
    let fit_border = ["width", "height"]
        .iter()
        .any(|key| !equal_value(&before[key], &after[key]));
    let camera_before = &before["camera"];
    let camera_after = &after["camera"];
    let configure_camera = changed_revision
        || fit_border
        || camera_before.is_null()
        || ["projection", "fov"]
            .iter()
            .any(|key| !equal_value(&camera_before[key], &camera_after[key]));
    let update_pose = !configure_camera
        && ["eye", "target", "up"]
            .iter()
            .any(|key| !equal_value(&camera_before[key], &camera_after[key]));
    let update_ortho = !configure_camera
        && camera_after["projection"] == "orthographic"
        && !equal_value(&camera_before["orthoHeight"], &camera_after["orthoHeight"]);
    let update_settings = changed_settings(before, after);
    Plan {
        reload_scene,
        update_material,
        update_visibility,
        update_settings,
        choose_device: update_settings
            && (reload_scene || !has_device || !equal_value(&before["device"], &after["device"])),
        configure_camera,
        update_pose,
        update_ortho,
        fit_border,
        skip_capture: configure_camera
            || update_settings
            || !equal_value(camera_before, camera_after),
    }
}
