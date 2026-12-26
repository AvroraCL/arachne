import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {writer} from '../mesh-glb.mjs';
import {execFileSync} from 'node:child_process';
import {bindData} from '../public/animation-rig-data.mjs';
import {createTestRun} from './test-run-directory.mjs';

function riggedPanels(){
  const doc={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0,1,2]}],
    nodes:[{name:'Left',mesh:0,skin:0},{name:'Right',mesh:0,skin:0},{name:'Root',children:[3]},{name:'Tip'}],
    skins:[{joints:[2,3]}],materials:[{name:'A'},{name:'B'}],accessors:[],bufferViews:[],buffers:[{}]};
  const w=writer(doc,Buffer.alloc(0));
  // Rows 0 and 3 coincide but carry different weights and morph displacements.
  const POSITION=w.attribute([0,0,0,1,0,0,1,1,0,0,0,0,0,1,0],'VEC3',5126);
  const TEXCOORD_0=w.attribute([0,0,1,0,1,1,0,0,0,1],'VEC2',5126);
  const indices=w.attribute([0,1,2,3,2,4],'SCALAR',5125);
  const joints=w.attribute(Array.from({length:5},()=>[0,1,0,0]).flat(),'VEC4',5123);
  const primitives=[0,1].map(material=>{
    const weights=Array.from({length:5},(_,i)=>material?i/4:1-i/4);
    const WEIGHTS_0=w.attribute(weights.flatMap(v=>[v,1-v,0,0]),'VEC4',5126);
    const deltas=w.attribute(weights.flatMap((_,i)=>[0,0,material*5+i+1]),'VEC3',5126);
    return {material,indices,attributes:{POSITION,TEXCOORD_0,JOINTS_0:joints,WEIGHTS_0},targets:[{POSITION:deltas}]};
  });
  doc.meshes=[{weights:[0],extras:{targetNames:['Flex']},primitives}];
  return w.finish();
}

async function bindings(doc){
  const data=await fs.readFile(doc.source.reviewSource);
  const {scene}=await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset,data.byteOffset+data.length),'');
  for(const [id,name] of ['Left','Right'].entries())scene.getObjectByName(name).userData.modelingObject=id;
  return bindData(scene,doc.paint.animation).meshes.map(m=>{
    const delta=new Map(m.shapes[0].indices.map((i,k)=>[i,m.shapes[0].delta[3*k+2]]));
    return {name:m.name,rows:m.weights.map((row,i)=>[Object.fromEntries(row),delta.get(i)])};
  });
}

test('arrays remap imported weights and shapes across split rows, material slots and shared instances',async t=>{
  await using tmp=await createTestRun('rig-array-');
  process.env.ARACHNE_DATA_DIR=tmp.path;process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  const {importModelProject}=await import('../model-registration.mjs');
  const {read,travel,commit}=await import('../store.mjs');
  const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
  t.after(stopMeshWorker);
  const file=path.join(tmp.path,'panels.glb');
  await fs.writeFile(file,riggedPanels());
  for(const uniqueMaterial of [false,true]){
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Panels'});
    const before=read(id),original=await bindings(before);
    const op={type:'array',node:1,primitive:0,axis:'X',count:2,mm:2000,uniqueMaterial};
    const edited=await editProjectMesh(before,{revision:before.revision,operation:op});
    const after=read(id),actual=await bindings(after);
    const copies=original.slice(2).map(p=>({name:p.name,rows:[0,1,2,3,2,4].map(i=>p.rows[i])}));
    const expected=[...original.slice(0,2),...uniqueMaterial?[...copies,...copies]:
      copies.map(p=>({...p,rows:[...p.rows,...p.rows]}))];
    assert.deepEqual(actual,expected);
    const undo=travel(id,edited.revision,'undo');
    assert.deepEqual(await bindings(read(id)),original);
    travel(id,undo.revision,'redo');
    assert.deepEqual(await bindings(read(id)),expected);
    const reopened=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',
      "import {read} from './store.mjs'; console.log(JSON.stringify(read(process.argv[1])))",id],
      {cwd:path.resolve(import.meta.dirname,'..'),encoding:'utf8'}));
    assert.deepEqual(await bindings(reopened),expected);
    const grow={...op,count:3};
    const third=await editProjectMesh(reopened,{revision:reopened.revision,index:0,operation:grow});
    assert.deepEqual(await bindings(read(id)),[...original.slice(0,2),...uniqueMaterial?
      [copies[0],copies[1],copies[0],copies[0],copies[1],copies[1]]:
      copies.map(p=>({...p,rows:[...p.rows,...p.rows,...p.rows]}))]);
    // A changed weight on the last copy must not disappear when shrinking.
    const changed=commit(id,third.revision,next=>{
      const bone=next.paint.animation.bones[0];
      bone.bindings.Right.weights[uniqueMaterial?18:12]=.4;
      return next;
    },'独立绘制副本权重');
    await assert.rejects(editProjectMesh(read(id),{revision:changed.revision,index:0,operation:op}),/独立的蒙皮权重/);
    assert.equal(read(id).revision,changed.revision);
    assert.equal(read(id).paint.animation.bones[0].bindings.Right.weights[uniqueMaterial?18:12],.4);
    const restored=travel(id,changed.revision,'undo');
    await editProjectMesh(read(id),{revision:restored.revision,index:0,operation:op});
    assert.deepEqual(await bindings(read(id)),expected);
    if(uniqueMaterial)continue;
    const stack=async(action,to)=>editProjectMesh(read(id),{revision:read(id).revision,stack:{action,index:0,node:1,to}});
    const doubled=await stack('duplicate');
    assert.deepEqual(await bindings(read(id)),[...expected.slice(0,2),...expected.slice(2).map(p=>({...p,rows:[...p.rows,...p.rows]}))]);
    travel(id,doubled.revision,'undo');
    const linked=await stack('link',0);
    const peers=expected.slice(2).map(p=>({...p,name:'Left'}));
    assert.deepEqual(await bindings(read(id)),[...peers,...expected.slice(2)]);
    await editProjectMesh(read(id),{revision:linked.revision,index:0,operation:grow});
    const expanded=copies.map(p=>({...p,rows:[...p.rows,...p.rows,...p.rows]}));
    assert.deepEqual(await bindings(read(id)),[...expanded.map(p=>({...p,name:'Left'})),...expanded]);
  }
});
