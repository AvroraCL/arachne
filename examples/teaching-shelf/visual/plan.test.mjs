import test from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "./plan.mjs";
const plan = await buildPlan();
test("all nine input operations match native geometry and recorded data", () => {
  assert.equal(plan.proof.operations, 9);
  assert.equal(plan.proof.endpoints, 9);
  assert.ok(plan.proof.vertexError < 2e-6);
  assert.equal(plan.proof.sourceSamples, 18);
  assert.equal(plan.proof.rawFrames, 150);
  assert.equal(plan.proof.actualKeys, 6);
  assert.equal(plan.proof.equivalentKeys, 3);
});
test("copy source unchanged; next duplicate starts at source and only then separates", () => {
  for (const step of [5, 6]) {
    const f = plan.frames.filter((f) => f.step === step);
    const pre = f.find((x) => x.previewSource),
      overlap = f.find((x) => x.copyOverlap),
      end = f.at(-1);
    assert.equal(pre.active, null);
    assert.ok(pre.parts.some((p) => p.id === pre.source));
    assert.deepEqual(
      overlap.parts.find((p) => p.id === overlap.active).matrix,
      overlap.parts.find((p) => p.id === overlap.source).matrix,
    );
    assert.deepEqual(
      overlap.parts.find((p) => p.id === overlap.source).matrix,
      end.parts.find((p) => p.id === overlap.source).matrix,
    );
    assert.notDeepEqual(
      end.parts.find((p) => p.id === end.active).matrix,
      end.parts.find((p) => p.id === end.source).matrix,
    );
  }
});
test("every transform has a held pre-state, numerical phase and confirmed endpoint", () => {
  for (let step = 1; step <= 9; step++) {
    const f = plan.frames.filter((f) => f.step === step);
    assert.ok(f.length > 24);
    assert.equal(f[0].confirmed, false);
    assert.ok(f.some((x) => x.cueIndex === 2 && !x.confirmed));
    assert.equal(f.at(-1).confirmed, true);
    assert.equal(f.at(-1).cueIndex, f.at(-1).op.keys.length - 1);
    assert.equal(f[0].op.recorded, step <= 6);
    assert.ok(f.every((x) => x.op.caption === undefined));
  }
});
test("hero is explicitly an actual final-state preview, chapters align to presentation positions", () => {
  assert.deepEqual(plan.frames[0].parts, plan.frames.at(-1).parts);
  assert.equal(plan.frames.at(-1).kind, "hero");
  for (const c of plan.chapters)
    assert.equal(plan.frames[c.start].phase, c.phase);
  assert.equal(plan.frames.length, 514);
});
test("the six native teaching tracks retain each of their 25 authored poses", () => {
  for (let step = 1; step <= 6; step++) {
    const frames = plan.frames.filter((f) => f.step === step),
      seq = frames[0].op.seq;
    assert.equal(seq.length, 25);
    for (const parts of seq)
      assert.ok(
        frames.some((f) => JSON.stringify(f.parts) === JSON.stringify(parts)),
        `missing pose in step ${step}`,
      );
  }
});
