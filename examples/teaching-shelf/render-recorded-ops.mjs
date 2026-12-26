import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const root = path.resolve(import.meta.dirname, "../../workbench/console");
const require = createRequire(path.join(root, "package.json"));
const { Matrix4, Vector3, Quaternion } = require("three"),
  sharp = require("sharp");
const { unpack, writer, worldMatrix } = await import(
  pathToFileURL(root + "/mesh-glb.mjs")
);
const { launchRenderBrowser } = await import(
  pathToFileURL(root + "/render-browser.mjs")
);
const { validateFlow } = await import(
  pathToFileURL(root + "/public/ui-flow.mjs")
);
const [src, flow, oracle, out] = process.argv.slice(2);
if (!src || !flow || !oracle || !out)
  throw Error(
    "usage: node render-recorded-ops.mjs initial.glb recorded-flow.json native-final.glb out",
  );
const base = "http://127.0.0.1";
const input = await fs.readFile(src),
  d = unpack(input),
  final = unpack(await fs.readFile(oracle));
const script = validateFlow(JSON.parse(await fs.readFile(flow, "utf8"))),
  sha = (b) => createHash("sha256").update(b).digest("hex");
// Narrow optional proof: one root object at a time, object-transform recordings only.
// Render interpolated recorded TRS samples; no historical GUI/keys are invented.
const fps = 24,
  width = 960,
  height = 540,
  states = [],
  plan = [];
let camera,
  sel,
  mat = d.doc.nodes.map((_, i) => worldMatrix(d.doc, i)),
  lastKey;
assert.deepEqual(
  d.doc.scenes[0].nodes,
  d.doc.nodes.map((_, i) => i),
);
assert.ok(
  d.doc.nodes.every((n) => n.mesh !== undefined && !n.children?.length),
);
assert.equal(d.doc.nodes.length, 3, "this shelf proof supports three root mesh objects");
assert.equal(final.doc.nodes.length, d.doc.nodes.length);
assert.ok(input.length <= 1024 * 1024, "source exceeds proof limit");
const equal = (a, b) =>
  Math.max(...a.elements.map((v, i) => Math.abs(v - b.elements[i])));
function sample(mats, selected, label) {
  const state = { mats: mats.map((m) => m.toArray()), camera, selected, label };
  const key = JSON.stringify(state);
  if (key !== lastKey) {
    states.push(state);
    lastKey = key;
  }
  plan.push(states.length - 1);
  assert.ok(plan.length <= 1800 && states.length <= 256, "proof frame budget exceeded");
}
function decompose(m) {
  const p = new Vector3(),
    q = new Quaternion(),
    s = new Vector3();
  m.decompose(p, q, s);
  assert.ok(equal(m, new Matrix4().compose(p, q, s)) < 1e-7, "non TRS gesture");
  return { p, q, s };
}
function interpolate(a, b, t) {
  const A = decompose(a),
    B = decompose(b);
  return new Matrix4().compose(
    A.p.lerp(B.p, t),
    A.q.slerp(B.q, t),
    A.s.lerp(B.s, t),
  );
}
function nameOf(m) {
  const { p, q, s } = decompose(m),
    tiny = 1e-5;
  if (
    p.length() > tiny &&
    Math.abs(q.w) > 1 - tiny &&
    s.distanceTo(new Vector3(1, 1, 1)) < tiny
  )
    return `Move · ${p
      .toArray()
      .map((v) => v.toFixed(2))
      .join(", ")} m (GLB XYZ)`;
  if (s.distanceTo(new Vector3(1, 1, 1)) > tiny)
    return `Scale · ${s
      .toArray()
      .map((v) => v.toFixed(2))
      .join(" / ")}`;
  return `Rotate · ${((2 * Math.acos(Math.min(1, Math.abs(q.w))) * 180) / Math.PI).toFixed(1)}°`;
}
for (const step of script.steps) {
  if (step.op === "view") {
    assert.equal(typeof step.value, "object");
    camera = step.value;
    continue;
  }
  if (
    step.op === "click" &&
    (step.target === "workspace.modeling" ||
      /^scene\.object\.\d+$/.test(step.target))
  )
    continue;
  assert.equal(step.op, "drag");
  assert.equal(step.target, "viewport.transform");
  const { ids, model, path: track } = step.value;
  assert.equal(model, sha(input));
  assert.equal(ids.length, 1);
  sel = ids[0];
  assert.ok(mat[sel] && camera);
  const samples = track.map((x) => ({
    ms: x[0],
    m: new Matrix4().fromArray(x, 1),
  }));
  const end = samples.at(-1),
    label = `Object ${sel} · ${nameOf(end.m)}`;
  assert.ok(equal(samples[0].m, new Matrix4()) < 1e-7);
  const hold = () => sample(mat, sel, label);
  for (let i = 0; i < 12; i++) hold();
  const duration = Math.max(0.75, end.ms / 1000),
    n = Math.ceil(duration * fps);
  for (let i = 0; i <= n; i++) {
    const t = (end.ms * i) / n;
    let j = samples.findIndex((x) => x.ms >= t);
    if (j < 0) j = samples.length - 1;
    const b = samples[j],
      a = samples[Math.max(0, j - 1)],
      u = b.ms === a.ms ? 1 : (t - a.ms) / (b.ms - a.ms);
    const delta = interpolate(a.m, b.m, u),
      next = mat.map((m) => m.clone());
    next[sel].premultiply(delta);
    sample(next, sel, label);
  }
  mat[sel].premultiply(end.m);
  for (let i = 0; i < 14; i++) hold();
}
const error = Math.max(
  ...mat.map((m, i) => equal(m, worldMatrix(final.doc, i))),
);
assert.ok(error < 1e-10, `native final matrix discrepancy ${error}`);
assert.ok(
  d.bin.equals(final.bin.subarray(0, d.bin.length)) &&
    final.bin.subarray(d.bin.length).every((v) => v === 0),
);
await fs.mkdir(out, { recursive: false });
const sources = states.map((s) => {
  const doc = structuredClone(d.doc);
  doc.nodes.forEach((n, i) => {
    delete n.translation;
    delete n.rotation;
    delete n.scale;
    n.matrix = s.mats[i];
    n.name = `record-object-${i}`;
  });
  return writer(doc, d.bin).finish();
});
const importmap = (
    await fs.readFile(root + "/public/paint.html", "utf8")
  ).match(/<script type="importmap">.*?<\/script>/s)[0],
  mime = {
    ".mjs": "text/javascript",
    ".js": "text/javascript",
    ".wasm": "application/wasm",
    ".json": "application/json",
    ".glb": "model/gltf-binary",
    ".png": "image/png",
  };
const browser = await launchRenderBrowser({
  executablePath: process.env.ARACHNE_BROWSER,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
let count = 0;
const start = performance.now();
try {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== base) return route.abort();
    if (u.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html>" + importmap + "<body></body>",
      });
    if (u.pathname === "/native-stage-view.mjs")
      return route.fulfill({
        path: path.resolve(
          root,
          "../../examples/teaching-desk/native-stage-view.mjs",
        ),
        contentType: "text/javascript",
      });
    const m = u.pathname.match(/^\/stage\/(\d+)\.glb$/);
    if (m)
      return route.fulfill({
        body: sources[Number(m[1])],
        contentType: "model/gltf-binary",
      });
    const vendor = u.pathname.startsWith("/vendor/"),
      dir = path.join(root, vendor ? "node_modules" : "public"),
      f = path.resolve(dir, u.pathname.slice(vendor ? 8 : 1));
    if (!f.startsWith(dir + path.sep)) return route.abort();
    try {
      return await route.fulfill({
        path: f,
        contentType: mime[path.extname(f)] ?? "application/octet-stream",
      });
    } catch {
      return route.abort();
    }
  });
  await page.goto(base);
  await page.evaluate(
    async ({ width, height }) => {
      window.stageView = await import("/native-stage-view.mjs");
      window.stageView.open(width, height);
    },
    { width, height },
  );
  for (let i = 0; i < states.length; i++) {
    const s = states[i],
      r = await page.evaluate(
        ({ i, s, name }) =>
          window.stageView.loadCapture(
            "/stage/" + i + ".glb",
            s.camera,
            name,
            false,
          ),
        { i, s, name: `record-object-${s.selected}` },
      );
    assert.ok(r.selected && r.meshes === 3);
    const png = Buffer.from(r.png.split(",")[1], "base64");
    const svg = Buffer.from(
      `<svg width="${width}" height="${height}"><text x="24" y="38" font-family="sans-serif" font-size="22" fill="white" stroke="#263238" stroke-width=".7">${s.label}</text></svg>`,
    );
    await sharp(png)
      .composite([{ input: svg }])
      .png()
      .toFile(path.join(out, `pose-${i}.png`));
    count++;
  }
  await page.evaluate(() => window.stageView.close());
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
for (let i = 0; i < plan.length; i++)
  await fs.link(
    path.join(out, `pose-${plan[i]}.png`),
    path.join(out, `frame-${String(i).padStart(4, "0")}.png`),
  );
await fs.writeFile(
  path.join(out, "duration.json"),
  JSON.stringify({
    width,
    height,
    durationsMs: plan.map(
      (_, i) =>
        Math.round(((i + 1) * 1000) / fps) - Math.round((i * 1000) / fps),
    ),
  }),
);
await fs.writeFile(
  path.join(out, "report.json"),
  JSON.stringify(
    {
      source: sha(input),
      oracle: sha(await fs.readFile(oracle)),
      maxMatrixError: error,
      sourcePathSamples: script.steps
        .filter((s) => s.op === "drag")
        .reduce((a, s) => a + s.value.path.length, 0),
      rendered: count,
      frames: plan.length,
      seconds: plan.length / fps,
      wallSeconds: (performance.now() - start) / 1000,
    },
    null,
    2,
  ),
);
