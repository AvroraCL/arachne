import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import path from 'node:path';

// The exact native-stage helper is browser-only, but its ray/geometry
// computation is pure Three.js. Route only its unused viewport import to a
// stub; load actual Three.js from the project's existing dependencies.
const require=createRequire(new URL('../../workbench/console/package.json',import.meta.url));
const threeFile=path.join(path.dirname(require.resolve('three')),'three.module.js');
const packageRoot=path.dirname(path.dirname(threeFile));
const hooks=registerHooks({resolve(specifier,context,nextResolve){
  if(specifier==='/viewport3d.mjs')return {url:'data:text/javascript,export function createViewport(){throw Error("not used by ray test")}',shortCircuit:true};
  if(specifier==='three')return {url:pathToFileURL(threeFile).href,shortCircuit:true};
  if(specifier.startsWith('three/addons/'))return {url:pathToFileURL(path.join(packageRoot,'examples/jsm',specifier.slice('three/addons/'.length))).href,shortCircuit:true};
  return nextResolve(specifier,context);
}});
const THREE=await import('three');
const {visibleSelectionAnchor}=await import('./native-stage-view.mjs');
hooks.deregister();
const camera={eye:[0,0,5],target:[0,0,0],up:[0,1,0],orthoHeight:4,fov:38,projection:'orthographic'};
const make=(size=1)=>new THREE.Mesh(new THREE.BoxGeometry(size,size,size),new THREE.MeshBasicMaterial());
const anchor=(root,target)=>visibleSelectionAnchor(root,target,camera,1280,720);
test('a visible actual surface provides a normalized anchor, not a centroid',()=>{
  const root=new THREE.Group(),selected=make();root.add(selected);
  const a=anchor(root,selected);
  assert.ok(a&&a.every(v=>v>=0&&v<=1));
  assert.notDeepEqual(a,[.5,.5]);
});
test('no label when target is offscreen, missing, hidden, or occluded',()=>{
  const root=new THREE.Group(),selected=make();root.add(selected);
  assert.equal(anchor(root,null),null);
  selected.position.x=100;assert.equal(anchor(root,selected),null);selected.position.x=0;
  selected.visible=false;assert.equal(anchor(root,selected),null);selected.visible=true;
  selected.material.visible=false;assert.equal(anchor(root,selected),null);selected.material.visible=true;
  selected.material.transparent=true;assert.equal(anchor(root,selected),null);selected.material.transparent=false;
  const blocker=make(2);blocker.position.z=1.5;root.add(blocker);
  assert.equal(anchor(root,selected),null);
  blocker.visible=false;assert.ok(anchor(root,selected));
});
test('selected descendant mesh is ray-tested in transformed world coordinates',()=>{
  const root=new THREE.Group(),selected=new THREE.Group(),child=make();
  selected.position.x=.8;selected.add(child);root.add(selected);
  const a=anchor(root,selected);assert.ok(a&&a[0]>.5);
  selected.visible=false;assert.equal(anchor(root,selected),null);
});
