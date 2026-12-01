//! Navigation and placement for workbench menus and tab lists.

#[no_mangle]
pub extern "C" fn menu_focus_index(count: i32, index: i32, key: u32, wrap: bool) -> i32 {
    if count <= 0 {
        return -1;
    }
    let last = count - 1;
    match key {
        0 if wrap && index <= 0 => last,
        0 => (index - 1).clamp(0, last),
        1 if wrap && index >= last => 0,
        1 => (index + 1).clamp(0, last),
        2 => 0,
        3 => last,
        4 => index.clamp(0, last),
        _ => -1,
    }
}

#[no_mangle]
pub extern "C" fn fit_menu_axis(anchor: f64, viewport: f64, size: f64, margin: f64) -> f64 {
    anchor.min(viewport - size - margin).max(margin)
}

#[no_mangle]
pub extern "C" fn chrome_menu_top(top: f64, bottom: f64, height: f64, viewport: f64) -> f64 {
    if bottom + height + 6. < viewport {
        bottom + 4.
    } else {
        (top - height - 4.).max(6.)
    }
}

#[no_mangle]
pub extern "C" fn select_menu_width(
    anchor: f64,
    viewport: f64,
    preferred: f64,
    margin: f64,
) -> f64 {
    anchor.max(preferred).min(viewport - margin * 2.)
}

#[no_mangle]
pub extern "C" fn position_select_menu(values: &mut [f64; 10], align_right: bool) {
    let [left, top, right, bottom, width, scroll_height, preferred_height, viewport_width, viewport_height, gap] =
        *values;
    let limit = if preferred_height == 0. {
        260.
    } else {
        preferred_height
    };
    let below = viewport_height - bottom - gap;
    let above = top - gap;
    let height = (scroll_height + 2.).min(limit);
    let required = if preferred_height == 0. {
        height.min(160.)
    } else {
        height
    };
    let opens_above = below < required && above > below;
    let space = if opens_above { above } else { below };
    let room = (space - gap).min(limit).max(0.);
    let anchor = if align_right { right - width } else { left };
    let y = if opens_above {
        top - gap - height.min(room)
    } else {
        bottom + gap
    };
    values[0] = (fit_menu_axis(anchor, viewport_width, width, gap) + 0.5).floor();
    values[1] = (y + 0.5).floor();
    values[2] = room.floor();
}

#[no_mangle]
pub extern "C" fn menu_scroll_offset(
    scroll: f64,
    top: f64,
    height: f64,
    viewport: f64,
    head: f64,
) -> f64 {
    let bottom = top + height;
    if top < scroll + head {
        top - head
    } else if bottom > scroll + viewport - 5. {
        bottom - viewport + 5.
    } else {
        scroll
    }
}
