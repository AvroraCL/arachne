// V8 visual language: dark teal stage, warm editorial header and star timeline,
// progressive keycaps, selection/source callouts, no caption or dashboard.
const gold = "#d7b77c",
  ivory = "#f1e7d3",
  mint = "#9bf1dd",
  lilac = "#d2c2fc",
  muted = "#8da2a6";
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
const font = "Noto Sans CJK SC, sans-serif",
  serif = "Noto Serif CJK SC, serif";
const svg = (w, h, body) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`,
  );
const text = (
  x,
  y,
  s,
  {
    size = 17,
    fill = ivory,
    weight = 400,
    anchor = "start",
    family = font,
    opacity = 1,
  } = {},
) =>
  `<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" opacity="${opacity}">${esc(s)}</text>`;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const star = (x, y, r = 6, fill = gold) =>
  `<path d="M${x - r} ${y}Q${x} ${y - 1} ${x} ${y - r}Q${x + 1} ${y} ${x + r} ${y}Q${x} ${y + 1} ${x} ${y + r}Q${x - 1} ${y} ${x - r} ${y}Z" fill="${fill}"/>`;
export function background(f, r, w, h) {
  let body = `<defs><radialGradient id="v" cx="56%" cy="44%" r="74%"><stop offset="0" stop-color="#2a4549"/><stop offset=".6" stop-color="#192d34"/><stop offset="1" stop-color="#101b24"/></radialGradient><linearGradient id="gridfade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6c939a" stop-opacity=".03"/><stop offset="1" stop-color="#617c84" stop-opacity=".20"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#v)"/>`;
  if (f.kind !== "intro" && f.kind !== "hero")
    body += `<g stroke="url(#gridfade)" stroke-width=".7">${r.grid.map((a) => `<path d="M${a[0].toFixed(2)} ${a[1].toFixed(2)}L${a[2].toFixed(2)} ${a[3].toFixed(2)}"/>`).join("")}</g>`;
  return svg(w, h, body);
}
function keycaps(f) {
  if (!f.op) return "";
  const keys = f.op.keys;
  const count = keys.length;
  const progress = f.frac ?? f.local;
  const index = f.cueIndex ?? 0;
  let x = 31,
    out = "";
  for (const [i, k] of keys.entries()) {
    const w = Math.max(37, k.length * 13 + 18),
      selected = i === index,
      done = i < index || f.confirmed,
      display =
        i === 2 && !f.confirmed && selected && /^[-.\d]+$/.test(k)
          ? k.slice(
              0,
              Math.max(
                1,
                Math.ceil(k.length * Math.min(1, progress * 2 + 0.1)),
              ),
            )
          : k;
    out += `<rect x="${x}" y="105" width="${w}" height="38" rx="6" fill="${selected ? (f.confirmed ? "#78dcc5" : "#99f0dc") : "#152731"}" stroke="${selected ? "#b5fff0" : done ? "#5c9c94" : "#527078"}" stroke-width="${selected ? 1.5 : 0.8}"/><path d="M${x + 6} 139H${x + w - 6}" stroke="${selected ? "#397c6d" : "#0a151a"}" opacity=".55" stroke-width="2"/>${text(x + w / 2, 131, display, { size: k.length > 5 ? 14 : 19, weight: 700, fill: selected ? "#133831" : done ? mint : "#c3d0cb", anchor: "middle", family: "DejaVu Sans Mono, monospace" })}`;
    x += w + 7;
  }
  return out;
}
function callout(point, label, color, w, h, side = "right") {
  if (!point) return "";
  let [ax, ay] = point;
  let boxW = Math.max(122, Array.from(label).length * 14 + 22),
    boxH = 30;
  boxW = Math.min(boxW, 350);
  const placeRight = ax + 28 + boxW < w - 24;
  let x = placeRight
    ? clamp(ax + 28, 340, w - boxW - 28)
    : clamp(ax - boxW - 28, 315, w - boxW - 28);
  let y = clamp(ay - 50, 84, h - 85);
  if (side === "left") y = clamp(ay + 30, 84, h - 85);
  let bx = placeRight ? x : x + boxW;
  return `<path d="M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${(y + boxH / 2).toFixed(1)}" fill="none" stroke="${color}" stroke-width="1" opacity=".9"/><circle cx="${ax}" cy="${ay}" r="3" fill="${color}" stroke="#15232c" stroke-width="1"/><rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="3" fill="#0e242e" stroke="${color}" stroke-opacity=".65"/><path d="M${x + 3} ${y + 4}V${y + 26}" stroke="${color}" stroke-width="2"/>${text(x + 12, y + 21, label, { size: 15, fill: color, weight: 600 })}`;
}
const stamp = (s) =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export function overlay(f, r, plan) {
  const w = plan.W,
    h = plan.H,
    hero = f.kind === "hero" || f.kind === "intro";
  let b = `<defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0d1b23" stop-opacity=".1"/><stop offset="1" stop-color="#101a22" stop-opacity=".86"/></linearGradient></defs>`;
  b +=
    star(24, 25, 6) +
    text(38, 34, "三层隔板", { size: 25, weight: 700, family: serif }) +
    `<path d="M38 42H139" stroke="${gold}" stroke-opacity=".7"/>` +
    text(155, 33, "DOT · Arachne 原生建模", { size: 14, fill: muted }) +
    text(w - 30, 33, "形体研究 / 比例与重复", {
      size: 17,
      fill: gold,
      family: serif,
      anchor: "end",
    });
  if (hero) {
    const title = f.kind === "intro" ? "成品预览" : "操作完成";
    b +=
      text(40, 103, title, { size: 36, weight: 700, family: serif }) +
      text(
        43,
        132,
        f.kind === "intro" ? "三层 · 变换练习" : "九次已验证变换 · 原生终态",
        { size: 16, fill: muted },
      );
  }
  if (f.op) {
    const op = f.op;
    b +=
      text(31, 66, op.title, { size: 22, weight: 700, fill: ivory }) +
      text(
        31,
        91,
        f.previewSource
          ? "先选择复制源"
          : f.copyOverlap
            ? "副本原位创建"
            : f.confirmed
              ? "✓ 已确认"
              : op.recorded
                ? "真实操作"
                : "等效按键",
        { size: 14, fill: f.confirmed ? mint : muted, weight: 500 },
      ) +
      keycaps(f);
    if (f.confirmed)
      b += text(31, 167, op.value, { size: 18, fill: mint, weight: 600 });
    // Compact direction cue, displayed only while the numeric move/rotation is active.
    if (
      r.axisGuide &&
      f.cueIndex === 2 &&
      !f.confirmed &&
      ["G", "R", "Shift+D"].includes(op.keys[0])
    ) {
      const d = r.axisGuide.delta,
        length = Math.hypot(...d),
        sign = Number(op.keys[2]) < 0 ? -1 : 1;
      const v = d.map((x) => (x / length) * 58 * sign),
        a = op.keys[0] === "R" ? r.axisGuide.center : [w - 95, h * 0.57];
      const x = a[0],
        y = a[1],
        x2 = x + v[0],
        y2 = y + v[1],
        n = [-v[1] / 58, v[0] / 58];
      b +=
        `<path d="M${x} ${y}L${x2} ${y2}" stroke="${mint}" stroke-width="1.5" ${op.keys[0] === "R" ? 'stroke-dasharray="4 3"' : ""}/><path d="M${x2} ${y2}L${x2 - v[0] * 0.18 + n[0] * 4} ${y2 - v[1] * 0.18 + n[1] * 4}L${x2 - v[0] * 0.18 - n[0] * 4} ${y2 - v[1] * 0.18 - n[1] * 4}Z" fill="${mint}"/>` +
        text(x2 + 7, y2 - 3, r.axisGuide.axis, {
          size: 14,
          fill: mint,
          weight: 700,
        });
    }
    if (f.active !== null && r.anchors.active)
      b += callout(
        r.anchors.active,
        f.copyOverlap
          ? "副本与源件重合"
          : `${op.copy ? "当前副本" : "当前选中"} · 隔板 ${f.active + 1}`,
        mint,
        w,
        h,
        "right",
      );
    if (f.source !== null && r.anchors.source && !f.copyOverlap)
      b += callout(
        r.anchors.source,
        `${f.previewSource ? "待复制" : "源件"} · 隔板 ${f.source + 1}`,
        lilac,
        w,
        h,
        "left",
      );
    if (f.previewSource)
      b += text(31, 168, "源件保持不变", { size: 14, fill: lilac });
  }
  const y = h - 26,
    left = 30,
    right = w - 108,
    p = left + ((right - left) * f.index) / (plan.frames.length - 1);
  b += `<rect width="${w}" height="44" x="0" y="${h - 44}" fill="url(#fade)"/><path d="M${left} ${y}H${right}" stroke="#8a9da3" stroke-opacity=".38" stroke-dasharray="2 4"/><path d="M${left} ${y}H${p}" stroke="${gold}" stroke-width="1.4" opacity=".85"/>`;
  for (const c of plan.chapters) {
    const x = left + ((right - left) * c.start) / (plan.frames.length - 1);
    b += star(x, y, 3, f.index >= c.start ? gold : "#6c7a7b");
    if (c.phase === f.phase)
      b += text(clamp(x, 60, right - 30), h - 7, c.label, {
        size: 13,
        fill: gold,
        anchor: "middle",
        family: serif,
      });
  }
  b +=
    star(p, y, 7, ivory) +
    text(
      w - 27,
      y + 5,
      `${stamp(f.index / plan.fps)} / ${stamp(plan.frames.length / plan.fps)}`,
      { size: 13, fill: "#b7c0c0", anchor: "end", family: serif },
    );
  return svg(w, h, b);
}
