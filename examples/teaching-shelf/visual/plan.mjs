// Presentation adapter. No authored narration or invented keyboard events.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { reconcile } from "../receipt-adapter.mjs";
import {deriveTeaching} from "../../../workbench/console/scripts/lesson/derive-teaching.mjs";
export const consoleRoot = path.resolve(
  import.meta.dirname,
  "../../../workbench/console",
);
const require = createRequire(path.join(consoleRoot, "package.json"));
export const THREE = require("three");
const { Matrix4, Vector3, Quaternion } = THREE;
const { unpack, worldMatrix, rows } = await import(
  pathToFileURL(path.join(consoleRoot, "mesh-glb.mjs"))
);
const { validateFlow } = await import(
  pathToFileURL(path.join(consoleRoot, "public/ui-flow.mjs"))
);
export const fps = 24,
  W = 1280,
  H = 720;
export const ease = (t) => {
  t = Math.max(0, Math.min(1, t));
  return t * t * (3 - 2 * t);
};
const hash = (b) => createHash("sha256").update(b).digest("hex");
const M = (x) => new Matrix4().fromArray(x);
const id = (p) => Number(p.id.slice(6)) - 1;
const maxDiff = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const partsFrom = (f) => f.parts.map((p) => ({ id: id(p), matrix: p.matrix }));
function decomp(m) {
  const p = new Vector3(),
    q = new Quaternion(),
    s = new Vector3();
  m.decompose(p, q, s);
  assert.ok(
    maxDiff(m.elements, new Matrix4().compose(p, q, s).elements) < 1e-7,
    "not TRS",
  );
  assert.ok(
    s.toArray().every((x) => x > 0),
    "unsupported reflection",
  );
  return { p, q, s };
}
function mix(a, b, t) {
  const x = decomp(a),
    y = decomp(b);
  return new Matrix4().compose(
    x.p.lerp(y.p, t),
    x.q.slerp(y.q, t),
    x.s.lerp(y.s, t),
  );
}
const num = (n) => String(Number(n.toFixed(4)));
function equivalent(delta) {
  const { p, q, s } = decomp(delta),
    eps = 1e-6;
  const axis = ["X", "Z", "Y"],
    rot = [q.x, q.y, q.z],
    tr = p.toArray(),
    sc = s.toArray();
  const nonzero = (a, b) =>
    a.map((v, i) => (Math.abs(v - b) > eps ? i : -1)).filter((i) => i >= 0);
  const t = nonzero(tr, 0),
    r = nonzero(rot, 0),
    z = nonzero(sc, 1);
  if (z.length === 1 && !t.length && !r.length)
    return {
      title: "沿轴缩放",
      keys: ["S", axis[z[0]], num(sc[z[0]]), "Enter"],
      value: `${axis[z[0]]} × ${num(sc[z[0]])}`,
    };
  if (t.length === 1 && !r.length && !z.length) {
    const i = t[0],
      v = tr[i] * (i === 2 ? -1 : 1);
    return {
      title: "沿轴移动",
      keys: ["G", axis[i], num(v), "Enter"],
      value: `${axis[i]} ${v >= 0 ? "+" : ""}${num(v)} m`,
    };
  }
  if (r.length === 1 && !z.length && !t.length) {
    const i = r[0],
      v = ((2 * Math.atan2(rot[i], q.w) * 180) / Math.PI) * (i === 2 ? -1 : 1);
    return {
      title: "绕轴旋转",
      keys: ["R", axis[i], num(v), "Enter"],
      value: `${axis[i]} ${v >= 0 ? "+" : ""}${num(v)}°`,
    };
  }
  throw Error("未识别的组合矩阵：拒绝推断快捷键");
}
function cameraFor(states, angle = 0, hero = false) {
  const dir = new Vector3(
    Math.sin(0.71 + angle),
    0.66,
    Math.cos(0.71 + angle),
  ).normalize();
  const right = new Vector3()
    .crossVectors(new Vector3(0, 1, 0), dir)
    .normalize();
  const up = new Vector3().crossVectors(dir, right).normalize();
  let xmin = Infinity,
    xmax = -Infinity,
    ymin = Infinity,
    ymax = -Infinity,
    zmin = Infinity,
    zmax = -Infinity,
    ground = Infinity;
  for (const f of states)
    for (const p of f) {
      const m = M(p.matrix);
      for (const x of [-1, 1])
        for (const y of [-1, 1])
          for (const z of [-1, 1]) {
            const v = new Vector3(x, y, z).applyMatrix4(m);
            const a = v.dot(right),
              b = v.dot(up),
              c = v.dot(dir);
            xmin = Math.min(xmin, a);
            xmax = Math.max(xmax, a);
            ymin = Math.min(ymin, b);
            ymax = Math.max(ymax, b);
            zmin = Math.min(zmin, c);
            zmax = Math.max(zmax, c);
            ground = Math.min(ground, v.y);
          }
    }
  if (!Number.isFinite(xmin)) return null;
  const h = Math.max(
      (ymax - ymin) / (hero ? 0.8 : 0.74),
      (xmax - xmin) / ((W / H) * (hero ? 0.8 : 0.69)),
      0.24,
    ),
    w = (h * W) / H;
  const aim = right
    .clone()
    .multiplyScalar((xmin + xmax) / 2 - (hero ? 0 : 0.11) * w)
    .addScaledVector(up, (ymin + ymax) / 2 + 0.015 * h)
    .addScaledVector(dir, (zmin + zmax) / 2);
  return {
    target: aim.toArray(),
    eye: aim
      .clone()
      .addScaledVector(dir, Math.max(8, h * 3))
      .toArray(),
    up: [0, 1, 0],
    projection: "orthographic",
    fov: 38,
    orthoHeight: h,
    ground: ground - 0.025,
  };
}
function blendCamera(a, b, t) {
  if (!a) return b;
  const v = (a, b) => a.map((x, i) => x + (b[i] - x) * t);
  return {
    ...b,
    target: v(a.target, b.target),
    eye: v(a.eye, b.eye),
    orthoHeight: Math.exp(
      Math.log(a.orthoHeight) * (1 - t) + Math.log(b.orthoHeight) * t,
    ),
    ground: a.ground + (b.ground - a.ground) * t,
  };
}
export async function buildPlan(
  evidence = path.resolve(import.meta.dirname, "../evidence"),
) {
  const read = async (f) => fs.readFile(path.join(evidence, f)),
    json = async (f) => JSON.parse(await read(f));
  const trace = JSON.parse(
      await fs.readFile(path.resolve(evidence, "../trace.json"), "utf8"),
    ),
    report = await json("report.json");
  const rec = reconcile(trace, report);
  assert.ok(rec.verified, rec.reason);
  const cube = unpack(await read("00-cube.glb")),
    positions = rows(
      cube,
      cube.doc.meshes[0].primitives[0].attributes.POSITION,
      "VEC3",
    );
  let endpoints = 0,
    vertexError = 0;
  function check(parts, data) {
    const g = unpack(data);
    assert.equal(g.doc.nodes.length, parts.length);
    for (const p of parts) {
      const n = g.doc.nodes[p.id],
        mesh = g.doc.meshes[n.mesh].primitives[0];
      const actual = rows(g, mesh.attributes.POSITION, "VEC3");
      assert.deepEqual(actual, positions);
      const pi = rows(cube, cube.doc.meshes[0].primitives[0].indices, "SCALAR"),
        qi = rows(g, mesh.indices, "SCALAR");
      assert.deepEqual(pi, qi);
      const a = M(p.matrix),
        b = worldMatrix(g.doc, p.id);
      for (const v of positions)
        vertexError = Math.max(
          vertexError,
          new Vector3(...v)
            .applyMatrix4(a)
            .distanceTo(new Vector3(...v).applyMatrix4(b)),
        );
    }
    assert.ok(vertexError < 2e-6, "native geometry differs");
    endpoints++;
  }
  const operations = [];
  // Measurements from actual evaluated cube vertices and verified world matrices.
  // They are world AABBs, not inferred local extents or a new authored geometry.
  const measured=(parts)=>parts.map(p=>{
    const box=new THREE.Box3();for(const v of positions)box.expandByPoint(new Vector3(...v).applyMatrix4(M(p.matrix)));
    const [x,y,z]=box.getSize(new Vector3()).toArray(),[cx,cy,cz]=box.getCenter(new Vector3()).toArray();
    return {id:"plate-"+(p.id+1),size:[x,z,y],center:[cx,-cz,cy],matrix:p.matrix,measurement:"world-aabb",coordinateFrame:"GUI Z-up"};
  });
  const base = trace.initial.map((p) => ({ id: id(p), matrix: p.matrix }));
  check(base, await read("00-cube.glb"));
  for (const [i, s] of trace.steps.entries()) {
    const r = report.steps[i],
      terminal = await read(r.label + "-after.glb");
    assert.equal(hash(terminal), r.after.sha256);
    const seq = s.frames.map(partsFrom);
    check(seq.at(-1), terminal);
    const key = s.keys,
      active = id({ id: s.activeId }),
      source = id({ id: s.sourceId });
    operations.push({
      title: s.duplicate
        ? "复制 · 等距排列"
        : s.tool === "scale"
          ? "设置" + { X: "宽度", Y: "深度", Z: "厚度" }[s.axis]
          : "定位首层",
      chapter: i < 3 ? 0 : i === 3 ? 1 : 2,
      before: s.before.map((p) => ({ id: id(p), matrix: p.matrix })),
      seq,
      active,
      source: s.duplicate ? source : null,
      keys: key,
      recorded: true,
      value:
        s.tool === "scale"
          ? `${s.axis} × ${num(s.value)}`
          : `Z +${num(s.value)} m`,
      copy: !!s.duplicate,
      rawTeaching:{operation:{tool:s.tool,axis:s.axis,value:s.value,duplicate:!!s.duplicate},keys:s.keys,receipt:r,proof:rec.receipts[i],selection:{active:s.activeId,source:s.duplicate?s.sourceId:null},previous:s.before,next:s.after,truthStatus:"verified"},
    });
  }
  const sourceBytes = await read("07-reopened.glb"),
    src = unpack(sourceBytes),
    flow = validateFlow(await json("recorded-motion.json")),
    oracle = await read("recorded-motion-final.glb");
  const proof = await json("recorded-motion-proof.json");
  assert.equal(hash(sourceBytes), proof.source);
  assert.equal(hash(oracle), proof.oracle);
  let current = src.doc.nodes.map((_, i) => ({
    id: i,
    matrix: worldMatrix(src.doc, i).toArray(),
  }));
  check(current, sourceBytes);
  let samples = 0;
  for (const f of flow.steps) {
    if (
      f.op === "view" ||
      (f.op === "click" &&
        (f.target === "workspace.modeling" ||
          /^scene\.object\.\d+$/.test(f.target)))
    )
      continue;
    assert.equal(f.op, "drag");
    assert.equal(f.target, "viewport.transform");
    assert.equal(f.value.kind, "objects");
    assert.equal(f.value.model, proof.source);
    assert.equal(f.value.ids.length, 1);
    const active = f.value.ids[0],
      track = f.value.path;
    assert.equal(maxDiff(track[0].slice(1), new Matrix4().elements), 0);
    const end = M(track.at(-1).slice(1)),
      info = equivalent(end);
    samples += track.length;
    const before = structuredClone(current),
      seq = [];
    for (let i = 0; i <= 24; i++) {
      const t = (track.at(-1)[0] * i) / 24;
      let j = track.findIndex((v) => v[0] >= t);
      if (j < 0) j = track.length - 1;
      const a = track[Math.max(0, j - 1)],
        b = track[j],
        u = a[0] === b[0] ? 1 : (t - a[0]) / (b[0] - a[0]);
      const dx = mix(M(a.slice(1)), M(b.slice(1)), u);
      seq.push(
        before.map((p) =>
          p.id === active
            ? { id: p.id, matrix: dx.clone().multiply(M(p.matrix)).toArray() }
            : p,
        ),
      );
    }
    current = before.map((p) =>
      p.id === active
        ? { id: p.id, matrix: end.clone().multiply(M(p.matrix)).toArray() }
        : p,
    );
    seq[24] = current;
    operations.push({
      ...info,
      chapter: 3,
      before,
      seq,
      active,
      source: null,
      recorded: false,
      copy: false,
      rawTeaching:{operation:{tool:({G:"move",R:"rotate",S:"scale"})[info.keys[0]],axis:info.keys[1],value:Number(info.keys[2])},keys:info.keys,proof:{matrixDelta:end.elements,source:proof.source,oracle:proof.oracle},selection:{active:"plate-"+(active+1),source:null},previous:measured(before),next:measured(current),truthStatus:"equivalent"},
    });
  }
  check(current, oracle);
  assert.equal(samples, proof.sourcePathSamples);
  assert.equal(operations.length, 9);
  for(const op of operations)op.autoTeaching=deriveTeaching(op.rawTeaching);
  // Stage cameras hold during transformations; smoothly reframe across boundaries.
  const frames = [],
    chapters = [],
    add = (f) => {
      frames.push({ ...f, index: frames.length });
    };
  const last = current,
    heroN = 36;
  for (let i = 0; i < heroN; i++)
    add({
      kind: "intro",
      parts: last,
      camera: cameraFor([last], -0.22 + (0.38 * i) / (heroN - 1), true),
      active: null,
      source: null,
      phase: -1,
      local: i / heroN,
    });
  const initCamera = cameraFor([base]);
  const start = frames.at(-1).camera;
  for (let i = 0; i < 24; i++)
    add({
      kind: "create",
      parts: i < 12 ? [] : base,
      camera: blendCamera(start, initCamera, ease(i / 12)),
      active: 0,
      source: null,
      phase: 0,
      local: i / 23,
      cueIndex: i < 6 ? 0 : i < 12 ? 1 : 2,
      confirmed: i >= 12,
      op: {
        title: "添加立方体",
        keys: ["Shift+A", "网格", "立方体"],
        recorded: true,
        value: "原生菜单",
        active: 0,
        rawTeaching:{operation:{kind:"part add",shape:"cube"},parts:[{name:"plate-1",shape:"cube",size:[2,2,2]}],selection:{active:"plate-1"},truthStatus:"candidate"},
        autoTeaching:deriveTeaching({operation:{kind:"part add",shape:"cube"},parts:[{name:"plate-1",shape:"cube",size:[2,2,2]}],selection:{active:"plate-1"},truthStatus:"candidate"}),
      },
    });
  let prevCamera = initCamera;
  for (const [i, o] of operations.entries()) {
    const cam = cameraFor([o.before, ...o.seq]),
      n = o.copy ? 52 : 44,
      pre = o.copy ? 14 : 10,
      action = o.copy ? 27 : 25;
    for (let k = 0; k < n; k++) {
      const frac = Math.max(0, Math.min(1, (k - pre) / (action - 1))),
        j = Math.round(frac * (o.seq.length - 1));
      let parts = k < pre ? o.before : o.seq[j];
      const active = o.copy && k < pre ? null : o.active;
      add({
        kind: "operation",
        parts,
        camera: blendCamera(prevCamera, cam, ease(Math.min(1, k / pre))),
        active,
        source: o.source,
        phase: o.chapter,
        op: o,
        step: i + 1,
        local: k / n,
        cueIndex:
          k >= pre + action
            ? o.keys.length - 1
            : o.copy && k < pre
              ? 0
              : k < pre
                ? k < pre / 2
                  ? 0
                  : 1
                : o.copy && k < pre + 3
                  ? 1
                  : 2,
        confirmed: k >= pre + action,
        copyOverlap: o.copy && k >= pre && j === 0,
        frac,
        previewSource: o.copy && k < pre,
      });
    }
    prevCamera = cam;
  }
  const doneStart = frames.length;
  for (let i = 0; i < 42; i++) {
    const c = cameraFor([last], 0.15 + (0.5 * i) / 41, true);
    add({
      kind: "hero",
      parts: last,
      camera: blendCamera(prevCamera, c, ease(i / 16)),
      active: null,
      source: null,
      phase: 4,
      local: i / 41,
    });
  }
  for (let phase = 0; phase <= 4; phase++)
    chapters.push({
      phase,
      start: frames.findIndex((f) => f.phase === phase),
      label: ["形体", "定位", "复制", "编辑", "完成"][phase],
    });
  assert.ok(frames.length <= 800);
  return {
    frames,
    chapters,
    doneStart,
    proof: {
      endpoints,
      vertexError,
      sourceSamples: samples,
      operations: operations.length,
      actualKeys: 6,
      equivalentKeys: 3,
      rawFrames: trace.steps.reduce((a, s) => a + s.frames.length, 0),
      source: proof.source,
      final: proof.oracle,
    },
    fps,
    W,
    H,
  };
}

export function semanticFrame(f,mode="automatic"){
  if(mode==="reference"||!f.op)return f;
  const raw=f.op.rawTeaching;
  if(mode==="raw")return {...f,activeLabel:"",sourceLabel:"",op:{...f.op,title:raw?.operation?.tool??raw?.operation?.kind??"",value:"",detail:"",cue:"",status:"仅原始操作记录",keys:raw?.truthStatus==="verified"||raw?.truthStatus==="equivalent"?raw.keys??[]:[]}};
  const t=f.op.autoTeaching;
  if(!t)throw Error("missing automatically derived teaching facts");
  const status=({verified:"真实操作",equivalent:"已验证等效操作",candidate:"界面候选 · 未完整回放",unsupported:"无直接等价入口",unknown:"操作语义待核验"})[t.truthStatus]??"操作语义待核验";
  return {...f,activeLabel:t.activeLabel?(f.copyOverlap?"副本与源件重合 · ":"当前选中 · ")+t.activeLabel:"",sourceLabel:t.sourceLabel?"源件 · "+t.sourceLabel:"",op:{...f.op,title:t.title??"建模操作",value:"",detail:t.parameterLines?.[0]??"",annotation:t.parameterLines?.[1]??t.parameterLines?.[0]??null,cue:t.cue??"",status,keys:t.keys??[],recorded:t.truthStatus==="verified"}};
}
