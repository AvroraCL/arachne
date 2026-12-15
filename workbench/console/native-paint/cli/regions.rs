//! Shared top-left UV frames for guides, local layout and delivery checks.
use super::Error;
use serde::Deserialize;
use std::{collections::BTreeMap, fs, path::Path};
pub type Bounds = [f64; 4];
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
pub struct Regions {
    pub material: String,
    pub regions: BTreeMap<String, Bounds>,
}
impl Regions {
    pub fn load(path: &Path) -> Result<Self> {
        let data: Self = serde_json::from_slice(&fs::read(path)?)
            .map_err(|e| Error::new("usage", format!("区域文件需要 material 和 regions：{e}")))?;
        data.validate()?;
        Ok(data)
    }
    pub fn validate(&self) -> Result<()> {
        if self.material.trim().is_empty() || self.regions.is_empty() {
            return Err(Error::new("usage", "缺少材质或区域").into());
        }
        for (name, b) in &self.regions {
            if name.trim().is_empty() || !super::draw::valid_bounds(*b) {
                return Err(Error::new("usage", format!("无效区域 {name}")).into());
            }
        }
        Ok(())
    }
    pub fn get(&self, name: &str) -> Result<Bounds> {
        self.regions
            .get(name)
            .copied()
            .ok_or_else(|| Error::new("usage", format!("找不到区域 {name}")).into())
    }
}
pub fn frame(region: Option<Bounds>, grid: Option<u32>) -> Result<Bounds> {
    let bounds = region.unwrap_or([0., 0., 1., 1.]);
    if !super::draw::valid_bounds(bounds) {
        return Err(Error::new("usage", "region 需 [左,上,右,下]，范围 0..1").into());
    }
    let Some(grid) = grid else { return Ok(bounds) };
    if region.is_none() {
        return Err(Error::new("usage", "--region-grid 需要每项都有 region").into());
    }
    let [l, t, r, b] = bounds;
    let side = f64::from(grid);
    let lo = |n: f64| (n * side).ceil() / side;
    let hi = |n: f64| (n * side).floor() / side;
    let snapped = [lo(l), lo(t), hi(r), hi(b)];
    if !super::draw::valid_bounds(snapped) {
        return Err(Error::new("usage", "region 在指定分辨率下没有完整像素").into());
    }
    Ok(snapped)
}
pub fn placement([x, y, u, v]: Bounds, local: Bounds) -> Result<serde_json::Value> {
    if !super::draw::valid_bounds(local) {
        return Err(Error::new("usage", "fit 需要局部范围 [左,上,右,下]，0..1").into());
    }
    let [l, t, r, b] = local;
    let (w, h) = ((r - l) * (u - x), (b - t) * (v - y));
    if w.max(h) < 0.01 {
        return Err(Error::new("usage", "文字框最长边须至少 0.01").into());
    }
    Ok(serde_json::json!({"x":x+(l+r)*(u-x)/2.,"y":y+(t+b)*(v-y)/2.,"fit":[w,h]}))
}
