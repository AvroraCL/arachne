// Complete source-tree renderer: frozen native receipts > plan > Arachne viewport
// > V8-style presentation > existing Arachne WebM encoder. No browser screenshots.
import path from "node:path";
import fs from "node:fs/promises";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { buildPlan, consoleRoot, semanticFrame } from "./plan.mjs";
import { background, overlay } from "./ui.mjs";
const require = createRequire(path.join(consoleRoot, "package.json")),
  sharp = require("sharp");
const { launchRenderBrowser } = await import(
  pathToFileURL(path.join(consoleRoot, "render-browser.mjs"))
);
const { encodeLesson } = await import(
  pathToFileURL(path.join(consoleRoot, "scripts/lesson/encode-lesson.mjs"))
);
const [outDir, mode] = process.argv.slice(2);
assert.ok(outDir, "usage: node render.mjs NEW_OUTPUT_DIR [--samples]");
const out = path.resolve(outDir);
await fs.mkdir(out, { recursive: false });
const ablation=mode==="--ablation"||mode==="--ablation-samples";
const variants=ablation?["reference","raw","automatic"]:[mode==="--automatic"?"automatic":"reference"];
const dirs=new Map(variants.map(v=>[v,path.join(out,ablation?v:"frames")]));
for(const d of dirs.values())await fs.mkdir(d);
const framesDir=dirs.get(variants[0]);
const plan = await buildPlan(),
  { W, H } = plan,
  origin = "http://127.0.0.1";
const importmap = (
  await fs.readFile(path.join(consoleRoot, "public/paint.html"), "utf8")
).match(/<script type="importmap">.*?<\/script>/s)[0];
const mime = {
  ".mjs": "text/javascript",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".glb": "model/gltf-binary",
  ".json": "application/json",
};
const browser = await launchRenderBrowser({
  executablePath: process.env.ARACHNE_BROWSER,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
let rendered = 0,
  captureSeconds = 0,
  compositeSeconds = 0;
const started = performance.now(),
  receipts = [];
try {
  const page = await browser.newPage({
    viewport: { width: W, height: H },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    if (u.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html>" + importmap + "<body></body>",
      });
    if (u.pathname === "/stage.mjs")
      return route.fulfill({
        path: path.resolve(import.meta.dirname, "stage.mjs"),
        contentType: "text/javascript",
      });
    if (u.pathname === "/cube.glb")
      return route.fulfill({
        path: path.resolve(import.meta.dirname, "../evidence/00-cube.glb"),
        contentType: "model/gltf-binary",
      });
    const vendor = u.pathname.startsWith("/vendor/"),
      dir = path.join(consoleRoot, vendor ? "node_modules" : "public"),
      file = path.resolve(dir, u.pathname.slice(vendor ? 8 : 1));
    if (!file.startsWith(dir + path.sep)) return route.abort();
    try {
      return await route.fulfill({
        path: file,
        contentType: mime[path.extname(file)] ?? "application/octet-stream",
      });
    } catch {
      return route.abort();
    }
  });
  await page.goto(origin);
  await page.evaluate(
    async ({ W, H }) => {
      window.stage = await import("/stage.mjs");
      await window.stage.open(W, H);
    },
    { W, H },
  );
  const indices =
    mode === "--samples" || mode === "--ablation-samples"
      ? [15, 56, 90, 165, 240, 260, 300, 349, 390, 445, 505]
      : plan.frames.map((_, i) => i);
  let lastKey, lastResult;
  for (const i of indices) {
    const f = plan.frames[i],
      key = JSON.stringify({
        parts: f.parts,
        camera: f.camera,
        active: f.active,
        source: f.source,
        kind: f.kind === "intro" || f.kind === "hero" ? "hero" : "work",
        copyOverlap: f.copyOverlap,
        axis: f.op?.keys[1],
      });
    let r = lastResult;
    const tc = performance.now();
    if (key !== lastKey) {
      r = await page.evaluate((f) => window.stage.capture(f), {
        parts: f.parts,
        camera: f.camera,
        active: f.active,
        source: f.source,
        kind: f.kind,
        copyOverlap: f.copyOverlap,
        axis: f.op?.keys[1],
      });
      lastResult = r;
      lastKey = key;
      rendered++;
      assert.deepEqual(
        r.matrix,
        f.parts.map((p) => p.matrix),
      );
    }
    captureSeconds += (performance.now() - tc) / 1000;
    const t = performance.now(),
      native = Buffer.from(r.png.split(",")[1], "base64");
    const meta = await sharp(native).metadata();
    assert.equal(meta.width, W);
    assert.equal(meta.height, H);
    assert.ok(meta.hasAlpha, "native canvas must retain alpha");
    const hashes={};
    for(const variant of variants){
      const presentation=semanticFrame(f,variant);
      const png=await sharp(background(f,r,W,H)).resize(W,H)
        .composite([{input:native},{input:overlay(presentation,r,plan)}]).png({compressionLevel:3}).toBuffer();
      await fs.writeFile(path.join(dirs.get(variant),`frame-${String(i).padStart(4,"0")}.png`),png);
      hashes[variant]=createHash("sha256").update(png).digest("hex");
    }
    compositeSeconds+=(performance.now()-t)/1000;
    receipts.push({i,sha256:hashes[variants[0]],hashes,nativeImageSha256:createHash("sha256").update(native).digest("hex"),visible:r.visible,active:f.active,source:f.source,anchors:r.anchors});
    if (i % 48 === 0) console.log("frame", i, "/", plan.frames.length);
  }
  await page.evaluate(() => window.stage.close());
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
const derivedOperations=[...new Map(plan.frames.filter(f=>f.step&&f.op).map(f=>[f.step,{step:f.step,raw:f.op.rawTeaching?.operation,reference:{title:f.op.title,value:f.op.value,keys:f.op.keys},automatic:f.op.autoTeaching}])).values()];
const result={...plan.proof,variants,rendered,captureSeconds,compositeSeconds,totalSeconds:(performance.now()-started)/1000,receipts,derivedOperations};
if(mode!=="--samples"&&mode!=="--ablation-samples"){
 const e=performance.now(),encoded={};
 for(const variant of variants){
  const dir=dirs.get(variant);
  await fs.writeFile(path.join(dir,"duration.json"),JSON.stringify({width:W,height:H,durationsMs:plan.frames.map((_,i)=>Math.round((i+1)*1000/plan.fps)-Math.round(i*1000/plan.fps))}));
  encoded[variant]=await encodeLesson({consoleDir:consoleRoot,framesDir:dir,output:path.join(out,ablation?variant+".webm":"lesson.webm"),fps:plan.fps});
 }
 result.encoded=ablation?encoded:encoded[variants[0]];result.encodeSeconds=(performance.now()-e)/1000;
}
result.totalSeconds=(performance.now()-started)/1000;
await fs.writeFile(path.join(out,"report.json"),JSON.stringify(result,null,2));
console.log(JSON.stringify({...result,receipts:undefined,derivedOperations:undefined}));
