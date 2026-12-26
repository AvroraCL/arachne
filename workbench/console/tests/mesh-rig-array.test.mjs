import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {writer} from '../mesh-glb.mjs';
import {execFileSync} from 'node:child_process';
import {bindData} from '../public/animation-rig-data.mjs';
import {createTestRun} from './test-run-directory.mjs';

function riggedPanels(scale){
  const doc={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0,1,2]}],
    nodes:[{name:'Left',mesh:0,skin:0},{name:'Right',mesh:0,skin:0},{name:'Root',children:[3]},{name:'Tip'}],
    skins:[{joints:[2,3]}],materials:[{name:'A'},{name:'B'}],accessors:[],bufferViews:[],buffers:[{}]};
  if(scale)for(const node of doc.nodes.slice(0,2))node.scale=scale;
  const w=writer(doc,Buffer.alloc(0));
  if(scale){
    const mat=[scale[0],0,0,0,0,scale[1],0,0,0,0,scale[2],0,0,0,0,1];
    const bufferView=w.append(Buffer.from(new Float32Array([...mat,...mat]).buffer));
    doc.skins[0].inverseBindMatrices=doc.accessors.push({bufferView,componentType:5126,count:2,type:'MAT4'})-1;
  }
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

test('mesh edits remap imported weights and shapes across split rows, material slots and shared instances',async t=>{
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

  for(const uniqueMaterial of [false,true]){
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Mirror'});
    const before=read(id),original=await bindings(before);
    const op={type:'mirror',node:1,primitive:0,axis:'Z',mm:2000,uniqueMaterial};
    const mirrored=await editProjectMesh(before,{revision:before.revision,operation:op});
    const parts=original.slice(2).map(p=>({...p,rows:[0,1,2,3,2,4].map(i=>p.rows[i])}));
    const expect=sign=>{
      const copies=original.slice(2).map(p=>({...p,rows:[2,1,0,4,2,3].map(i=>[p.rows[i][0],sign*p.rows[i][1]])}));
      return [...original.slice(0,2),...uniqueMaterial?[...parts,...copies]:
        parts.map((p,i)=>({...p,rows:[...p.rows,...copies[i].rows]}))];
    };
    assert.deepEqual(await bindings(read(id)),expect(-1));
    await editProjectMesh(read(id),{revision:mirrored.revision,index:0,operation:{...op,axis:'X'}});
    assert.deepEqual(await bindings(read(id)),expect(1));
  }
  for(const uniqueMaterial of [false,true]){
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Clip'});
    const before=read(id),original=await bindings(before);
    const operation={type:'mirror',node:1,primitive:0,axis:'X',mm:250,clip:true,uniqueMaterial};
    const edited=await editProjectMesh(before,{revision:before.revision,operation});
    const halves=original.slice(2).map(p=>{
      const keys=Object.keys(p.rows[1][0]);
      function blend(a,b){
        const weights=Object.fromEntries(keys.map(k=>[k,(p.rows[a][0][k]??0)*.75+(p.rows[b][0][k]??0)*.25]));
        return [weights,p.rows[a][1]*.75+p.rows[b][1]*.25];
      }
      return {...p,rows:[blend(0,1),p.rows[1],p.rows[2],blend(0,2),blend(3,2),p.rows[2],blend(4,2)]};
    });
    const mirrors=halves.map(p=>({...p,rows:[3,2,1,0,6,5,4].map(i=>p.rows[i])}));
    const expected=[...original.slice(0,2),...uniqueMaterial?[...halves,...mirrors]:
      halves.map((p,i)=>({...p,rows:[...p.rows,...mirrors[i].rows]}))];
    assert.deepEqual(await bindings(read(id)),expected);
    const undo=travel(id,edited.revision,'undo');
    assert.deepEqual(await bindings(read(id)),original);
    travel(id,undo.revision,'redo');
    assert.deepEqual(await bindings(read(id)),expected);
  }
  await fs.writeFile(file,riggedPanels([1,1,-2]));
  for(const [type,mode,order] of [['setOrigin','bounds',[0,1,2,3,2,4]],['applyTransform','all',[2,1,0,4,2,3]]]){
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:type});
    const before=read(id),original=await bindings(before);
    const operation={type,node:1,nodes:[1],mode};
    await editProjectMesh(before,{revision:before.revision,operation});
    const expected=original.map(p=>p.name==='Right'?{...p,rows:order.map(i=>p.rows[i])}:p);
    assert.deepEqual(await bindings(read(id)),expected);
  }
});
