//! Only explicit CLI arguments can authorize an install. The untrusted recipe
//! never supplies directories. Stage both volumes before changing either.
use super::{Result, Stage};
use arachne_paint::file_hash::file_sha256;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};
use zip::ZipArchive;

#[derive(clap::Args, Debug, Default)]
pub struct Options {
    /// 已有的游戏 UserSkins 根目录。默认仅列出差异
    #[arg(long,requires_all=["archive_dir","folder"])]
    pub user_skins: Option<PathBuf>,
    /// 已有的工程归档根目录
    #[arg(long, requires = "user_skins")]
    archive_dir: Option<PathBuf>,
    /// 两处共用的涂装文件夹名
    #[arg(long, requires = "user_skins")]
    folder: Option<String>,
    /// 确认同步两处成品及归档 ZIP
    #[arg(long, requires = "user_skins")]
    apply: bool,
    /// 专用文档改动后已核对 N 图及接缝
    #[arg(long, requires = "user_skins")]
    reviewed_images: bool,
    /// 手动记录已在游戏中验收的完整载具 ID。可重复，只接受已安装且未变动的车型
    #[arg(long, requires = "apply")]
    game_verified: Vec<String>,
}
fn valid(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 160
        && !name.contains("..")
        && !name.ends_with('.')
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' '))
        && name.trim() == name
        && !matches!(
            name.split('.')
                .next()
                .unwrap()
                .to_ascii_lowercase()
                .as_str(),
            "con"
                | "aux"
                | "nul"
                | "prn"
                | "com1"
                | "com2"
                | "com3"
                | "com4"
                | "com5"
                | "com6"
                | "com7"
                | "com8"
                | "com9"
                | "lpt1"
                | "lpt2"
                | "lpt3"
                | "lpt4"
                | "lpt5"
                | "lpt6"
                | "lpt7"
                | "lpt8"
                | "lpt9"
        )
}
fn plain(path: &Path, dir: bool) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err("不能同步到重解析点".into());
                }
            }
            if (dir && !meta.is_dir()) || (!dir && !meta.is_file()) {
                return Err(format!("拒绝链接或非普通目标 {}", path.display()).into());
            }
            Ok(true)
        }
    }
}
fn hash(path: &Path) -> Result<Option<String>> {
    if !plain(path, false)? {
        return Ok(None);
    }
    Ok(Some(file_sha256(path)?))
}
struct Change {
    path: PathBuf,
    staged: PathBuf,
    backup: PathBuf,
    before: Option<String>,
    after: String,
    moved: bool,
    written: bool,
}
impl Change {
    fn publish(&mut self) -> Result<()> {
        if hash(&self.path)? != self.before {
            return Err("同步期间目标被修改".into());
        }
        if self.before.is_some() {
            fs::rename(&self.path, &self.backup)?;
            self.moved = true;
            if hash(&self.backup)? != self.before {
                return Err("备份内容变化".into());
            }
        }
        // Same-volume atomic create, never replace a newly appeared file.
        fs::hard_link(&self.staged, &self.path)?;
        self.written = true;
        Ok(())
    }
    fn restore(&self) -> Result<()> {
        if self.written {
            if hash(&self.path)?.as_ref() != Some(&self.after) {
                return Err("目标已被外部修改".into());
            }
            fs::remove_file(&self.path)?;
        }
        if self.moved {
            fs::hard_link(&self.backup, &self.path)?;
        }
        Ok(())
    }
}
fn scratch(root: &Path) -> Result<Stage> {
    let dir = root.join(format!(".arachne-sync-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir)?;
    Ok(Stage(dir))
}

// Different compressors and ordering can produce different archive hashes.
// Adopt an existing ZIP only if every member (including its spelling) matches.
fn equivalent(path: &Path, expected: &BTreeMap<String, String>) -> Result<bool> {
    use sha2::{Digest, Sha256};
    let mut zip = ZipArchive::new(File::open(path)?)?;
    if zip.len() != expected.len() {
        return Ok(false);
    }
    let mut todo = expected.clone();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        let Some(want) = todo.remove(entry.name()) else {
            return Ok(false);
        };
        if entry.size() > 86 * 1024 * 1024 {
            return Ok(false);
        }
        let mut sum = Sha256::new();
        let size = entry.size();
        use std::io::Read;
        let mut buf = [0u8; 32768];
        let mut n = 0;
        loop {
            let got = entry.read(&mut buf)?;
            if got == 0 {
                break;
            }
            n += got as u64;
            if n > size {
                return Ok(false);
            }
            sum.update(&buf[..got]);
        }
        if n != size || arachne_paint::file_hash::digest_hex(sum.finalize()) != want {
            return Ok(false);
        }
    }
    Ok(todo.is_empty())
}

// Each approval belongs to the installed BLK and its exact referenced textures.
fn approvals(
    skin: &Value,
    old: &Value,
    hashes: &BTreeMap<String, String>,
    unchanged: &std::collections::BTreeSet<String>,
    verified: &[String],
) -> Result<BTreeMap<String, bool>> {
    let mut result = BTreeMap::new();
    let mut record = |id: &str, files: Vec<&str>| -> Result<()> {
        let blk = format!("{id}.blk");
        let same = std::iter::once(blk.as_str()).chain(files).all(|file| {
            unchanged.contains(file)
                && hashes
                    .get(file)
                    .is_some_and(|sha| old["hashes"][file].as_str() == Some(sha))
        });
        let confirm = verified.iter().any(|v| v == id);
        if confirm && !same {
            return Err(format!("{id} 尚未安装或内容有改动，请先安装并进游戏验收").into());
        }
        result.insert(
            id.to_owned(),
            same && (confirm || old["gameChecks"][id] == true),
        );
        Ok(())
    };
    let primary = skin["bundle"].as_str().ok_or("缺少主车 ID")?;
    let maps = skin["mappings"].as_array().ok_or("缺少主车映射")?;
    record(
        primary,
        maps.iter()
            .map(|m| m["to"].as_str().ok_or("缺少目标"))
            .collect::<std::result::Result<_, _>>()?,
    )?;
    for v in skin["vehicles"].as_array().into_iter().flatten() {
        let files = v["files"].as_array().ok_or("缺少车型文件")?;
        record(
            v["id"].as_str().ok_or("缺少车型 ID")?,
            files
                .iter()
                .map(|f| f.as_str().ok_or("文件名无效"))
                .collect::<std::result::Result<_, _>>()?,
        )?;
    }
    if verified.iter().any(|id| !result.contains_key(id)) {
        return Err("待验收车型不在本次交付中".into());
    }
    Ok(result)
}

pub(super) fn deliver(
    o: &Options,
    dir: &Path,
    report: &Value,
    recheck: impl FnOnce() -> Result<()>,
) -> Result<Value> {
    let name = o.folder.as_deref().ok_or("需要成品文件夹名")?;
    if !valid(name) {
        return Err("成品文件夹名无效".into());
    }
    let game = o
        .user_skins
        .as_ref()
        .ok_or("缺少游戏目录")?
        .canonicalize()?;
    let archive = o
        .archive_dir
        .as_ref()
        .ok_or("缺少归档目录")?
        .canonicalize()?;
    if game.starts_with(&archive)
        || archive.starts_with(&game)
        || !game.is_dir()
        || !archive.is_dir()
    {
        return Err("需要两个互不嵌套的目录".into());
    }
    let skin = &report["skin"];
    let ready = skin["installReady"] == true
        && (o.reviewed_images || skin["changedImages"].as_array().is_some_and(Vec::is_empty));
    if o.apply && !ready {
        return Err("只允许安装已核对车型的 v2 包。文档有改动时须复核 N 图与接缝".into());
    }
    let game_dir = game.join(name);
    let archive_dir = archive.join(name);
    plain(&game_dir, true)?;
    plain(&archive_dir, true)?;
    let state = archive.join(format!(".{name}.arachne-sync.json"));
    let state_before = hash(&state)?;
    let old: Value = if state_before.is_some() {
        let value: Value = serde_json::from_reader(File::open(&state)?)?;
        if value["project"] != report["project"]
            || value["game"] != json!(game)
            || value["folder"] != name
        {
            return Err("现有归档属于另一工程或游戏目录".into());
        }
        value
    } else {
        Value::Null
    };
    let pack = dir.join("skin.zip");
    let mut zip = ZipArchive::new(File::open(&pack)?)?;
    let local = scratch(&archive)?;
    let remote = scratch(&game)?;
    let mut hashes = BTreeMap::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        let file = entry.name().to_owned();
        if !valid(&file) || !(file.ends_with(".dds") || file.ends_with(".blk")) {
            return Err("游戏包有无效文件".into());
        }
        let staged = local.0.join(&file);
        let mut out = File::create_new(&staged)?;
        if io::copy(&mut entry, &mut out)? != entry.size() {
            return Err("解包长度不符".into());
        }
        out.sync_all()?;
        drop(out);
        hashes.insert(file, file_sha256(&staged)?);
    }
    if let Some(previous) = old["hashes"].as_object() {
        for key in previous.keys() {
            if !hashes.contains_key(key) {
                return Err(format!("新版已移除 {key}，请另选目录，避免留下旧映射").into());
            }
        }
    }
    let mut changes = Vec::new();
    let mut checks = Vec::new();
    let mut plan = Vec::new();
    let mut unchanged = std::collections::BTreeSet::new();
    let mut prepare = |path: PathBuf,
                       src: &Path,
                       root: &Path,
                       expected: &str,
                       prev: &Value|
     -> Result<()> {
        let before = hash(&path)?;
        let same = before.as_deref() == Some(expected);
        if same && path.parent() == Some(game_dir.as_path()) {
            unchanged.insert(path.file_name().unwrap().to_string_lossy().into_owned());
        }
        let conflict = !same && before.is_some() && prev.as_str() != before.as_deref();
        plan.push(json!({"path":path,"action":if same{"keep"}else if conflict{"conflict"}else if before.is_some(){"update"}else{"create"}}));
        if conflict && o.apply {
            return Err(format!("保留未知或已外部修改的文件 {}", path.display()).into());
        }
        checks.push((path.clone(), expected.to_owned()));
        if o.apply && !same {
            let staged = root.join(format!("new-{}", changes.len()));
            fs::copy(src, &staged)?;
            if file_sha256(&staged)? != expected {
                return Err("暂存校验失败".into());
            }
            changes.push(Change {
                path,
                staged,
                backup: root.join(format!("old-{}", changes.len())),
                before,
                after: expected.into(),
                moved: false,
                written: false,
            });
        }
        Ok(())
    };
    for (file, sha) in &hashes {
        for (dest, root) in [(&game_dir, &remote.0), (&archive_dir, &local.0)] {
            prepare(
                dest.join(file),
                &local.0.join(file),
                root,
                sha,
                &old["hashes"][file],
            )?;
        }
    }
    let existing = archive.join(format!("{name}.zip"));
    let mut zip_hash = file_sha256(&pack)?;
    if let Some(found) = hash(&existing)? {
        if found != zip_hash && equivalent(&existing, &hashes).unwrap_or(false) {
            zip_hash = found;
        }
    }
    prepare(existing, &pack, &local.0, &zip_hash, &old["zip"])?;
    let clean = plan.iter().all(|p| p["action"] != "conflict");
    let checks_by_id = approvals(skin, &old, &hashes, &unchanged, &o.game_verified)?;
    let mut receipt = json!({"installed":false,"ready":ready&&clean,"entries":plan,
        "gameChecks":checks_by_id,"gameVerified":checks_by_id.values().all(|ok| *ok)});
    if !o.apply {
        return Ok(receipt);
    }
    let metadata = json!({"project":report["project"],"revision":report["revision"],"game":game,
        "folder":name,"hashes":hashes,"zip":zip_hash,"gameChecks":checks_by_id});
    let staged = local.0.join("manifest");
    File::create_new(&staged)?.write_all(&serde_json::to_vec_pretty(&metadata)?)?;
    let after = file_sha256(&staged)?;
    changes.push(Change {
        path: state,
        staged,
        backup: local.0.join("manifest.old"),
        before: state_before,
        after,
        moved: false,
        written: false,
    });
    let journal = changes
        .iter()
        .map(|c| json!({"path":c.path,"old":c.backup,"before":c.before,"after":c.after}))
        .collect::<Vec<_>>();
    let mut record = File::create_new(local.0.join("recovery.json"))?;
    record.write_all(&serde_json::to_vec_pretty(&journal)?)?;
    record.sync_all()?;
    drop(record);
    recheck()?;
    for d in [&game_dir, &archive_dir] {
        if !plain(d, true)? {
            fs::create_dir(d)?;
        }
    }
    let result = (|| -> Result<()> {
        for c in &mut changes {
            c.publish()?;
        }
        for (path, sha) in checks {
            if hash(&path)? != Some(sha) {
                return Err(format!("回读校验失败 {}", path.display()).into());
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        let mut failed = false;
        for c in changes.iter().rev() {
            failed |= c.restore().is_err();
        }
        if failed {
            let msg = format!(
                "{e}，回退未完成，保留恢复清单 {} 和备份 {}",
                local.0.display(),
                remote.0.display()
            );
            std::mem::forget(local);
            std::mem::forget(remote);
            return Err(msg.into());
        }
        return Err(e);
    }
    receipt["installed"] = json!(true);
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use zip::{write::SimpleFileOptions, ZipWriter};
    fn make(path: &Path, content: &[u8]) {
        let mut zip = ZipWriter::new(File::create(path.join("skin.zip")).unwrap());
        zip.start_file("main.dds", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(content).unwrap();
        zip.finish().unwrap();
    }
    #[test]
    fn game_checks_expire_only_for_affected_vehicles() -> Result<()> {
        let skin = json!({"bundle":"base","mappings":[{"to":"gun.dds"}],"vehicles":[
            {"id":"west","files":["gun.dds","tower.dds"]}]});
        let mut hashes = ["base.blk", "west.blk", "gun.dds", "tower.dds"]
            .into_iter()
            .map(|f| (f.to_owned(), "old".to_owned()))
            .collect::<BTreeMap<_, _>>();
        let unchanged = hashes.keys().cloned().collect();
        let old = json!({"hashes":hashes,"gameChecks":{"base":true,"west":false}});
        assert!(approvals(&skin, &Value::Null, &hashes, &unchanged, &["west".into()]).is_err());
        assert!(approvals(&skin, &old, &hashes, &unchanged, &["unknown".into()]).is_err());
        let approved = approvals(&skin, &old, &hashes, &unchanged, &["west".into()])?;
        assert!(approved["base"] && approved["west"]);
        let old = json!({"hashes":hashes,"gameChecks":approved});
        hashes.insert("tower.dds".into(), "new".into());
        let next = approvals(&skin, &old, &hashes, &unchanged, &[])?;
        assert!(next["base"] && !next["west"]);
        assert!(approvals(&skin, &old, &hashes, &unchanged, &["west".into()]).is_err());
        hashes.insert("gun.dds".into(), "new".into());
        assert!(approvals(&skin, &old, &hashes, &unchanged, &[])?
            .values()
            .all(|v| !v));
        Ok(())
    }
    #[test]
    fn install_refuses_unconfirmed_or_external_changes_and_rolls_back() -> Result<()> {
        let tmp = scratch(&std::env::temp_dir())?;
        let game = tmp.0.join("UserSkins");
        let project = tmp.0.join("工程 归档");
        fs::create_dir(&game)?;
        fs::create_dir(&project)?;
        let mut opt = Options {
            folder: Some("shared".into()),
            user_skins: Some(game.clone()),
            archive_dir: Some(project.clone()),
            ..Default::default()
        };
        let mut report = json!({"project":"test","revision":9,"skin":{"bundle":"base","mappings":[{"to":"main.dds"}],"installReady":false,"changedImages":[]}});
        let run = |opt: &Options, report: &Value| deliver(opt, &tmp.0, report, || Ok(()));
        let a = game.join("shared/main.dds");
        let b = project.join("shared/main.dds");
        make(&tmp.0, b"v1");
        assert_eq!(run(&opt, &report)?["ready"], false);
        assert!(!a.exists() && !b.exists());
        opt.apply = true;
        assert!(run(&opt, &report).is_err());
        report["skin"]["installReady"] = true.into();
        assert_eq!(run(&opt, &report)?["installed"], true);
        assert_eq!(fs::read(&a)?, fs::read(&b)?);
        let foreign = game.join("shared/notes.txt");
        fs::write(&foreign, b"keep")?;
        make(&tmp.0, b"v2");
        // Change the second destination between staging and publication.
        let res = deliver(&opt, &tmp.0, &report, || {
            fs::write(&b, b"external")?;
            Ok(())
        });
        assert!(res.is_err());
        assert_eq!(fs::read(&a)?, b"v1");
        assert_eq!(fs::read(&b)?, b"external");
        assert!(run(&opt, &report).is_err());
        fs::write(&b, b"v1")?;
        run(&opt, &report)?;
        assert_eq!(fs::read(&a)?, b"v2");
        assert_eq!(fs::read(&b)?, b"v2");
        assert_eq!(fs::read(&foreign)?, b"keep");
        report["skin"]["changedImages"] = json!(["main.dds"]);
        assert!(run(&opt, &report).is_err());
        for bad in ["..", "CON", "/path", "a:b", "a.", ""] {
            assert!(!valid(bad));
        }
        Ok(())
    }
}
