// Native Arachne WebGL viewport; only display colors and edge lines are added.
// Three root nodes reuse the archived cube geometry. Model matrices are never
// edited in the project, and the source / receipt files remain untouched.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createViewport } from "/viewport3d.mjs";
let view,
  host,
  meshes = [],
  lines = [],
  root,
  errors = [],
  W,
  H;
const colors = {
  active: "#329b88",
  source: "#817b9e",
  rest: "#62717a",
  hero: "#b4d2cd",
};
const edges = {
  active: "#a8fff0",
  source: "#cec1ff",
  rest: "#8b9ea9",
  hero: "#d7eee9",
};
export async function open(width, height) {
  W = width;
  H = height;
  host = document.createElement("div");
  host.style.cssText = `position:absolute;left:0;top:0;width:${W}px;height:${H}px;overflow:hidden`;
  document.body.style.margin = "0";
  document.body.append(host);
  const gltf = await new GLTFLoader().loadAsync("/cube.glb");
  let base;
  gltf.scene.traverse((o) => {
    if (!base && o.isMesh) base = o;
  });
  if (!base) throw Error("archive cube missing");
  root = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const mesh = new THREE.Mesh(
      base.geometry,
      new THREE.MeshStandardMaterial({
        color: colors.rest,
        metalness: 0,
        roughness: 0.86,
      }),
    );
    mesh.name = `plate-${i + 1}`;
    mesh.userData.partId = i;
    mesh.matrixAutoUpdate = false;
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(base.geometry, 25),
      new THREE.LineBasicMaterial({
        color: edges.rest,
        transparent: true,
        opacity: 0.95,
        toneMapped: false,
        depthTest: true,
      }),
    );
    mesh.add(edge);
    root.add(mesh);
    meshes.push(mesh);
    lines.push(edge);
  }
  view = createViewport({
    host,
    localUI: true,
    previewOnly: true,
    clipRange: { near: 0.01, far: 100 },
    onStatus(message, kind) {
      if (kind === "error") errors.push(message);
    },
  });
  view.showPreviewModel(root, { preserveView: false });
  view.setEnvironment({
    background: "transparent",
    ground: false,
    grid: false,
  });
  view.setOverlays(false);
}
function buildCamera(c) {
  const s = c.orthoHeight / 2,
    w = (s * W) / H,
    camera = new THREE.OrthographicCamera(-w, w, s, -s, 0.01, 100);
  camera.position.fromArray(c.eye);
  camera.up.fromArray(c.up);
  camera.lookAt(new THREE.Vector3(...c.target));
  camera.updateMatrixWorld(true);
  return camera;
}
function screen(v, c) {
  const p = v.clone().project(c);
  return [((p.x + 1) * W) / 2, ((1 - p.y) * H) / 2, p.z];
}
function anchor(i, c) {
  const obj = meshes[i];
  if (!obj?.visible) return null;
  const ray = new THREE.Raycaster(),
    candidates = [];
  for (const axis of [0, 1, 2])
    for (const sign of [-1, 1])
      for (const u of [-0.65, 0, 0.65])
        for (const v of [-0.65, 0, 0.65]) {
          const a = [0, 0, 0];
          a[axis] = sign;
          a[(axis + 1) % 3] = u;
          a[(axis + 2) % 3] = v;
          const world = new THREE.Vector3(...a).applyMatrix4(obj.matrixWorld);
          const xy = screen(world, c);
          if (xy[0] < 0 || xy[0] > W || xy[1] < 0 || xy[1] > H) continue;
          ray.setFromCamera(
            new THREE.Vector2((2 * xy[0]) / W - 1, 1 - (2 * xy[1]) / H),
            c,
          );
          const hit = ray.intersectObjects(
            meshes.filter((m) => m.visible),
            false,
          )[0];
          if (hit?.object === obj && hit.point.distanceTo(world) < 0.005)
            candidates.push(xy);
        }
  if (!candidates.length) return null;
  return candidates.sort((a, b) => b[0] - a[0] || a[1] - b[1])[0].slice(0, 2);
}
export function capture(f) {
  if (!view) throw Error("stage not open");
  const hero = f.kind === "intro" || f.kind === "hero";
  for (const m of meshes) m.visible = false;
  for (const p of f.parts) {
    const m = meshes[p.id];
    m.visible = true;
    m.matrix.fromArray(p.matrix);
    m.matrixWorldNeedsUpdate = true;
    const role = hero
      ? "hero"
      : p.id === f.active
        ? "active"
        : p.id === f.source
          ? "source"
          : "rest";
    m.material.color.set(colors[role]);
    lines[p.id].material.color.set(edges[role]);
    lines[p.id].visible = !hero && role !== "rest";
  }
  if (f.copyOverlap && f.source !== null && f.active !== null)
    meshes[f.source].visible = false;
  root.updateMatrixWorld(true);
  view.applyCamera(f.camera);
  const png = view.capture(),
    cam = buildCamera(f.camera),
    anchors = { active: anchor(f.active, cam), source: anchor(f.source, cam) };
  // Project the actual UI axis in the same camera; no fake screen-space direction.
  let axisGuide = null;
  if (f.axis && f.active !== null && meshes[f.active]?.visible) {
    const center = new THREE.Vector3().setFromMatrixPosition(
      meshes[f.active].matrixWorld,
    );
    const unit = {
      X: new THREE.Vector3(1, 0, 0),
      Y: new THREE.Vector3(0, 0, -1),
      Z: new THREE.Vector3(0, 1, 0),
    }[f.axis];
    if (unit) {
      const a = screen(center, cam),
        b = screen(
          center.clone().addScaledVector(unit, f.camera.orthoHeight * 0.16),
          cam,
        );
      const delta = [b[0] - a[0], b[1] - a[1]];
      if (Math.hypot(...delta) > 20)
        axisGuide = { center: a.slice(0, 2), delta, axis: f.axis };
    }
  }
  const grid = [];
  const g = f.camera.ground,
    span = Math.max(5, Math.ceil(f.camera.orthoHeight * 3)),
    step = f.camera.orthoHeight > 2.5 ? 0.5 : 0.25;
  for (let v = -span; v <= span + 0.001; v += step) {
    const a = screen(new THREE.Vector3(v, g, -span), cam),
      b = screen(new THREE.Vector3(v, g, span), cam),
      c = screen(new THREE.Vector3(-span, g, v), cam),
      d = screen(new THREE.Vector3(span, g, v), cam);
    grid.push([a[0], a[1], b[0], b[1]], [c[0], c[1], d[0], d[1]]);
  }
  if (errors.length) throw Error(errors.join("\n"));
  return {
    png,
    anchors,
    axisGuide,
    grid,
    visible: meshes.filter((m) => m.visible).map((m) => m.userData.partId),
    matrix: f.parts.map((p) => meshes[p.id].matrix.toArray()),
  };
}
export function close() {
  view?.dispose();
  view = null;
  host?.remove();
}
