//! Classify unnamed PMX surfaces using the same joint influences as skinning.
pub(super) fn head(name: &str) -> bool {
    matches!(
        name.trim().to_lowercase().as_str(),
        "頭" | "头" | "head" | "頭部" | "头部" | "j_bip_c_head"
    )
}
fn hair(s: &str) -> bool {
    [
        "髪",
        "发丝",
        "头发",
        "髮",
        "前发",
        "後发",
        "hair",
        "ツインテ",
        "ポニテ",
    ]
    .iter()
    .any(|w| s.contains(w))
}
pub(super) fn influence(name: &str) -> [f32; 2] {
    [f32::from(head(name)), f32::from(hair(&name.to_lowercase()))]
}
pub(super) fn role(name: &str, color: [f32; 4], head: f32, hair_fraction: f32) -> &'static str {
    let s = name.to_lowercase();
    let has = |terms: &[&str]| terms.iter().any(|k| s.contains(k));
    if has(&[
        "眉",
        "まつげ",
        "lash",
        "brow",
        "白目",
        "眼白",
        "眼鏡",
        "glasses",
        "shadow",
    ]) {
        return "standard";
    }
    if has(&[
        "瞳",
        "虹彩",
        "眼",
        "目玉",
        "黒目",
        "瞼光",
        "iris",
        "eye",
        "pupil",
        "ハイライト",
    ]) {
        return "eye";
    }
    if hair(&s) || hair_fraction > 0.22 {
        return "hair";
    }
    if has(&["顔", "脸", "臉", "face"]) {
        return "face";
    }
    let [r, g, b, _] = color;
    let skin = has(&["肌", "skin", "皮肤"]) || (r > 0.5 && r > g && g > b && b > r * 0.42);
    if skin && head > 0.05 {
        return "face";
    }
    if skin {
        return "skin";
    }
    "standard"
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_and_weights() {
        let c = [0.8, 0.71, 0.62, 1.];
        assert_eq!(role("材質3", c, 0.32, 0.), "face");
        assert_eq!(role("材質3", c, 0., 0.), "skin");
        assert_eq!(role("材質4 eye2.bmp", c, 1., 0.), "eye");
        assert_eq!(role("eyebrow", c, 1., 0.), "standard");
        assert_eq!(role("材質2", [1.; 4], 0.2, 0.65), "hair");
    }
}
