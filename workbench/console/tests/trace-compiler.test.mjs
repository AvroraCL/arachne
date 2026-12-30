import {test} from 'node:test';
import assert from 'node:assert/strict';
import {traceCompiler} from '../public/trace-compiler.mjs';

function fixture(){
  const domElement=new EventTarget(),calls=[],pending=new Set([1]);
  let target='canvas',finish;
  const renderer={
    domElement,getRenderTarget:()=>target,getActiveCubeFace:()=>3,getActiveMipmapLevel:()=>2,
    setRenderTarget(next,face,level){target=next;calls.push([next,face,level]);},
    compile(mesh){calls.push([target,mesh.material.version]);return pending;},
    async compileAsync(mesh){this.compile(mesh);await new Promise(resolve=>{finish=resolve;});}
  };
  return {renderer,calls,pending,finish:()=>finish(),compiler:traceCompiler(renderer,()=>'linear')};
}
test('draft and full passes compile one final variant without holding the render target',async()=>{
  const {compiler,calls,finish,renderer}=fixture(),material={version:1};
  const a=compiler.schedule({material});
  material.version++;
  assert.equal(a,compiler.schedule({material}));
  await Promise.resolve();
  assert.equal(renderer.getRenderTarget(),'canvas');
  assert.deepEqual(calls,[['linear',undefined,undefined],['linear',2],['canvas',3,2]]);
  finish();await a;compiler.dispose();
});
test('context loss drops queued variants and releases pending compile polls',async()=>{
  const {compiler,calls,renderer,finish,pending}=fixture();
  const a=compiler.schedule({material:{version:1}});
  await Promise.resolve();
  const b=compiler.schedule({material:{version:2}});
  renderer.domElement.dispatchEvent(new Event('webglcontextlost'));
  assert.equal(pending.size,0);
  finish();await Promise.all([a,b]);compiler.dispose();
  assert.equal(calls.length,3);
});
test('a failed compile restores the target and surfaces the original error',async()=>{
  const {compiler,renderer}=fixture();
  renderer.compileAsync=()=>{throw Error('shader rejected');};
  await compiler.schedule({material:{}});
  assert.equal(renderer.getRenderTarget(),'canvas');
  assert.throws(compiler.check,/shader rejected/);
  compiler.dispose();
});
