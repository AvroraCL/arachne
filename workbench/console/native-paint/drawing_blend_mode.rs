//! Names and numeric modes shared by drawing validation and compositing.
pub(crate) const NORMAL: u8 = 0;
pub(crate) const MULTIPLY: u8 = 1;
pub(crate) const SCREEN: u8 = 2;
pub(crate) const OVERLAY: u8 = 3;
pub(crate) const HARD_LIGHT: u8 = 4;
pub(crate) const SOFT_LIGHT: u8 = 5;
pub(crate) const DARKEN: u8 = 6;
pub(crate) const LIGHTEN: u8 = 7;
pub(crate) const COLOR_DODGE: u8 = 8;
pub(crate) const COLOR_BURN: u8 = 9;
pub(crate) const LINEAR_DODGE: u8 = 10;
pub(crate) const LINEAR_BURN: u8 = 11;
pub(crate) const DIFFERENCE: u8 = 12;
pub(crate) const EXCLUSION: u8 = 13;
pub(crate) const SUBTRACT: u8 = 14;
pub(crate) const DIVIDE: u8 = 15;
pub(crate) const COLOR: u8 = 16;
pub(crate) const LUMINOSITY: u8 = 17;
pub(crate) const HUE: u8 = 18;
pub(crate) const SATURATION: u8 = 19;

pub(crate) fn drawing_blend_mode(name: &str) -> Result<u8, &'static str> {
    Ok(match name {
        "normal" | "passThrough" => NORMAL,
        "multiply" => MULTIPLY,
        "screen" => SCREEN,
        "overlay" => OVERLAY,
        "hardLight" => HARD_LIGHT,
        "softLight" => SOFT_LIGHT,
        "darken" => DARKEN,
        "lighten" => LIGHTEN,
        "colorDodge" => COLOR_DODGE,
        "colorBurn" => COLOR_BURN,
        "linearDodge" => LINEAR_DODGE,
        "linearBurn" => LINEAR_BURN,
        "difference" => DIFFERENCE,
        "exclusion" => EXCLUSION,
        "subtract" => SUBTRACT,
        "divide" => DIVIDE,
        "color" => COLOR,
        "luminosity" => LUMINOSITY,
        "hue" => HUE,
        "saturation" => SATURATION,
        _ => return Err("图层混合模式无效"),
    })
}
