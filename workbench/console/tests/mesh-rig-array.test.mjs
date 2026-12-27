import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {writeMotion} from '../public/animation-exchange.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {execFileSync} from 'node:child_process';
import {bindData} from '../public/animation-rig-data.mjs';
import {createTestRun} from './test-run-directory.mjs';

function riggedPanels(scale,slit=false){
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
  const TEXCOORD_0=w.attribute([0,0,1,0,1,1,0,slit ? .25 : 0,0,1],'VEC2',5126);
  const indices=w.attribute([0,1,2,3,2,4],'SCALAR',5125);
  const joints=w.attribute(Array.from({length:5},()=>[0,1,0,0]).flat(),'VEC4',5123);
  const primitives=[0,1].map(material=>{
    const weights=Array.from({length:5},(_,i)=>material?i/4:1-i/4);
    const WEIGHTS_0=w.attribute(weights.flatMap(v=>[v,1-v,0,0]),'VEC4',5126);
    const deltas=w.attribute(weights.flatMap((_,i)=>[0,0,material*5+i+1]),'VEC3',5126);
    return {material,indices,attributes:{POSITION,TEXCOORD_0,JOINTS_0:joints,WEIGHTS_0},targets:[{POSITION:deltas}]};
  });
  doc.meshes=[{weights:[0],extras:{targetNames:['Flex']},primitives}];
  const input=w.attribute([0,1],'SCALAR',5126),output=w.attribute([0,1],'SCALAR',5126);
  doc.accessors[input].min=[0];doc.accessors[input].max=[1];
  doc.animations=[{samplers:[{input,output}],channels:[0,1].map(node=>({sampler:0,target:{node,path:'weights'}}))}];
  return w.finish();
}

async function rig(doc){
  const data=await fs.readFile(doc.source.reviewSource);
  const {scene,parser}=await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset,data.byteOffset+data.length),'');
  const source=unpack(data).doc;
  scene.traverse(o=>{
    const id=parser.associations.get(o)?.nodes;
    if(source.nodes[id]?.mesh!=null)Object.assign(o.userData,{modelingObject:id,modelingLabel:source.nodes[id].name});
  });
  return bindData(scene,doc.paint.animation);
}

async function bindings(doc){
  return (await rig(doc)).meshes.map(m=>{
    const delta=new Map();
    for(const shape of m.shapes)shape.indices.forEach((i,k)=>{
      assert(!delta.has(i),'distinct shapes on joined meshes must stay on their original vertices');
      delta.set(i,shape.delta[3*k+2]);
    });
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
  const expanded=[0,1,2,3,2,4],parts=selected=>({nodes:[1],parts:[{primitive:0,selected}]});
  for(const [op,order,both] of [
    [{type:'weightedNormals'},expanded,true],
    [{type:'curveDeform',axis:'X',angle:12},expanded,true],
    [{type:'shrinkwrap',cutter:0,mm:2},expanded,true],
    [{type:'setNormals',triangles:[0],axis:[0,0,1]},expanded],
    [{type:'markSeam',...parts([0,1])},expanded],
    [{type:'vertexPatch',moves:[[1,[1.1,0,0]]]},expanded],
    [{type:'flipNormals',...parts([0])},[2,1,0,3,2,4]]
  ]){
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:op.type});
    const before=read(id),original=await bindings(before);
    const edited=await editProjectMesh(before,{revision:before.revision,operation:{node:1,primitive:0,...op}});
    const expected=original.map((p,j)=>j===2||j===3&&both?{...p,rows:order.map(i=>p.rows[i])}:p);
    assert.deepEqual(await bindings(read(id)),expected,op.type);
    const undo=travel(id,edited.revision,'undo');
    assert.deepEqual(await bindings(read(id)),original);
    travel(id,undo.revision,'redo');
    assert.deepEqual(await bindings(read(id)),expected);
  }
  {
    // Separate the material sheets, keeping distinct weights on coincident
    // rows within each sheet. Both objects still instance the same mesh.
    const {doc,bin}=unpack(riggedPanels()),out=writer(doc,bin);
    doc.meshes[0].primitives[1].attributes.POSITION=out.attribute([2,0,0,3,0,0,3,1,0,2,0,0,2,1,0],'VEC3',5126);
    const shell=path.join(tmp.path,'shell.glb');
    await fs.writeFile(shell,out.finish());
    {
      const {id}=await importModelProject(shell,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Subdivision'});
      const before=read(id),original=await bindings(before);
      const op={type:'subdivide',node:1,primitive:0,count:1};
      const edited=await editProjectMesh(before,{revision:before.revision,operation:op});
      function average(rows){
        const keys=new Set(rows.flatMap(([weights])=>Object.keys(weights)));
        const mean=pick=>rows.reduce((sum,row)=>sum+pick(row),0)/rows.length;
        return [Object.fromEntries([...keys].map(id=>[id,mean(row=>row[0][id]??0)])),mean(row=>row[1])];
      }
      function refine(face){
        return face.map((c,i)=>[c,average([c,face[(i+1)%face.length]]),average(face),average([c,face[(i+face.length-1)%face.length]])]);
      }
      async function verify(levels,project=id){
        const actual=await bindings(read(project));
        assert.deepEqual(actual.slice(0,2),original.slice(0,2));
        for(const [j,p] of original.slice(2).entries()){
          let faces=[[0,1,2],[3,2,4]].map(tri=>tri.map(i=>p.rows[i]));
          for(let i=0;i<levels;i++)faces=faces.flatMap(refine);
          const expected=faces.flat();
          assert.equal(actual[j+2].rows.length,expected.length);
          actual[j+2].rows.forEach(([weights,z],i)=>{
            assert.ok(Math.abs(z-expected[i][1])<1e-6,'shape '+i+' '+z+' != '+expected[i][1]);
            for(const key of new Set([...Object.keys(expected[i][0]),...Object.keys(weights)]))
              assert.ok(Math.abs((weights[key]??0)-(expected[i][0][key]??0))<1e-6,'weight '+i);
          });
        }
      }
      await verify(1);
      const undo=travel(id,edited.revision,'undo');
      assert.deepEqual(await bindings(read(id)),original);
      travel(id,undo.revision,'redo');await verify(1);
      const revise=changes=>editProjectMesh(read(id),{revision:read(id).revision,index:0,operation:{...op,...changes}});
      await revise({count:2});await verify(2);
      await revise({count:1});await verify(1);
      await revise({disabled:true});await verify(0);
      await revise({count:2});await verify(2);
      const reopened=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',
        "import {read} from './store.mjs'; console.log(JSON.stringify(read(process.argv[1])))",id],
        {cwd:path.resolve(import.meta.dirname,'..'),encoding:'utf8'}));
      assert.deepEqual(await bindings(reopened),await bindings(read(id)));
      const stack=action=>editProjectMesh(read(id),{revision:read(id).revision,stack:{action,index:0,node:1,to:0}});
      const duplicate=await stack('duplicate');
      await verify(4);
      travel(id,duplicate.revision,'undo');
      await stack('link');
      const peers=await bindings(read(id));
      assert.deepEqual(peers.slice(0,2),peers.slice(2).map(p=>({...p,name:'Left'})));
      await revise({count:1});
      const smaller=await bindings(read(id));
      assert.deepEqual(smaller.slice(0,2),smaller.slice(2).map(p=>({...p,name:'Left'})));
      travel(id,read(id).revision,'undo');
      travel(id,read(id).revision,'undo');
      const sculpted=commit(id,read(id).revision,next=>{
        next.paint.animation.shapes.find(s=>s.object==='Right').deltas[2]=[1,2,3];
        return next;
      },'独立修改细分中心形态');
      await assert.rejects(revise({disabled:true}),/独立的蒙皮权重/);
      assert.equal(read(id).revision,sculpted.revision);
      travel(id,sculpted.revision,'undo');
      const changed=commit(id,read(id).revision,next=>{
        next.paint.animation.bones[0].bindings.Right.weights[1]=.4;
        return next;
      },'独立绘制细分中点权重');
      await assert.rejects(revise({count:1}),/独立的蒙皮权重/);
      assert.equal(read(id).revision,changed.revision);
      assert.equal(read(id).paint.animation.bones[0].bindings.Right.weights[1],.4);

      const {id:sculpt}=await importModelProject(shell,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Sculpt'});
      const level=(count,changes)=>editProjectMesh(read(sculpt),{revision:read(sculpt).revision,
        operation:{node:1,type:'multires',count,...changes}});
      await level(1);await verify(1,sculpt);
      await level(1,{targets:[{primitive:1,vertices:[0],positions:[2.2,.1,.01]}]});
      await verify(1,sculpt);
      await level(2);await verify(2,sculpt);
      await level(0);await verify(0,sculpt);
      await level(1);await verify(1,sculpt);
      await level(1,{finish:true});
      await level(1);await verify(2,sculpt);

    }
    // UV0 is full. New caps and walls on face edits are moved into a
    // fresh material after the original two, including reversed bottoms.
    const walls=[0,1,1,0,1,2,2,1,2,4,4,2,4,3,3,4],back=[2,1,0,4,2,3];
    for(const [operation,order,isolated] of [
      [{type:'extrude',triangles:[0,1],mm:5},back,[...expanded,...walls]],
      [{type:'extrude',triangles:[0,1],mm:-5},expanded,[...back,...walls]],
      [{type:'inset',triangles:[0],mm:5},expanded,[0,1,1,0,1,2,2,1,2,0,0,2]],
      [{type:'extrudeEdges',offset:[0,-.1,0],...parts([0,1])},[...expanded,1,0,0,1]]
    ]){
      const {id}=await importModelProject(shell,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:operation.type});
      const original=await bindings(read(id)),op={node:1,primitive:0,...operation};
      const edited=await editProjectMesh(read(id),{revision:read(id).revision,operation:op});
      const copy=ids=>({...original[2],rows:ids.map(i=>original[2].rows[i])});
      const expected=original.map((p,j)=>j===2?copy(order):p);
      if(isolated)expected.push(copy(isolated));
      assert.deepEqual(await bindings(read(id)),expected,operation.type);
      const undo=travel(id,edited.revision,'undo');
      assert.deepEqual(await bindings(read(id)),original);
      travel(id,undo.revision,'redo');
      if(op.mm)await editProjectMesh(read(id),{revision:read(id).revision,index:0,operation:{...op,mm:op.mm*2}});
      assert.deepEqual(await bindings(read(id)),expected);
      if(op.type==='extrude'){
        await editProjectMesh(read(id),{revision:read(id).revision,index:0,operation:{...op,mm:-op.mm}});
        expected[2]=copy(op.mm>0?expanded:back);
        expected[4]=copy([...(op.mm>0?back:expanded),...walls]);
        assert.deepEqual(await bindings(read(id)),expected);
      }
    }
    for(const [type,uniqueMaterial] of [['array',false],['mirror',true]]){
      const {id}=await importModelProject(shell,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Insert'});
      const original=await bindings(read(id));
      const array={type,node:1,primitive:0,axis:'X',mm:5000,count:2,uniqueMaterial};
      await editProjectMesh(read(id),{revision:read(id).revision,operation:array});
      const changed=commit(id,read(id).revision,next=>{
        const target=next.paint.animation.shapes.find(s=>s.object==='Right');
        target.deltas[uniqueMaterial?13:7]=[0,0,100];
        return next;
      },'只修改第二份形态');
      const operation={type:'extrude',node:1,primitive:0,triangles:[0,1],mm:5};
      await editProjectMesh(read(id),{revision:changed.revision,beforeModifiers:true,operation});
      const draw=(slot,rows,copy)=>{
        const p=original[slot];
        return {...p,rows:rows.map(i=>copy&&slot===2&&i===1?[p.rows[i][0],100]:p.rows[i])};
      };
      const base=[draw(2,back),draw(3,expanded),draw(2,[...expanded,...walls])];
      const mirror=type==='mirror';
      const copies=[draw(2,mirror?expanded:back,true),draw(3,mirror?back:expanded,true),
        draw(2,[...(mirror?back:expanded),...walls],true)];
      const expected=[...original.slice(0,2),...uniqueMaterial?[...base,...copies]:
        base.map((p,i)=>({...p,rows:[...p.rows,...copies[i].rows]}))];
      assert.deepEqual(await bindings(read(id)),expected);
    }
    {
      const {id}=await importModelProject(shell,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Nested copies'});
      const apply=(operation,beforeModifiers)=>editProjectMesh(read(id),{revision:read(id).revision,
        beforeModifiers,operation:{node:1,primitive:0,...operation}});
      await apply({type:'array',axis:'X',mm:5000,count:2,uniqueMaterial:true});
      await apply({type:'mirror',axis:'X',mm:10000});
      commit(id,read(id).revision,next=>{
        next.paint.animation.shapes.find(s=>s.object==='Right').deltas[31]=[0,0,111];
        return next;
      },'独立修改镜像中的第二份形态');
      const edited=await apply({type:'inset',triangles:[0],mm:5},true);
      const locations=async()=> (await bindings(read(id))).slice(2).map(p=>
        p.rows.flatMap(([,z],i)=>z===111?[i]:[]));
      assert.deepEqual(await locations(),[[],[],[],[7],[],[13,14,16,19]]);
      travel(id,edited.revision,'undo');
      assert.deepEqual(await locations(),[[],[],[7],[]]);
    }
    {
      const {id}=await importModelProject(shell,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Multi-extrude'});
      const original=await bindings(read(id));
      const targets=[0,1].map(node=>({node,primitive:0,triangles:[0,1]}));
      const operation={type:'extrude',node:0,primitive:0,targets,mm:5};
      await editProjectMesh(read(id),{revision:read(id).revision,operation});
      const copy=(slot,order)=>({...original[slot],rows:order.map(i=>original[slot].rows[i])});
      const expected=[0,2].flatMap(i=>[copy(i,back),copy(i+1,expanded),copy(i,[...expanded,...walls])]);
      assert.deepEqual(await bindings(read(id)),expected);
    }
    const {id}=await importModelProject(shell,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Shell'});
    const before=read(id),original=await bindings(before);
    const op={type:'solidify',node:1,primitive:0,mm:2,rim:true};
    const edited=await editProjectMesh(before,{revision:before.revision,operation:op});
    const outer=[0,1,2,3,2,4],inner=[2,1,0,4,2,3];
    const rim=[1,0,0,1,3,4,4,3,2,1,1,2,4,2,2,4];
    const expected=order=>[...original.slice(0,2),...original.slice(2).map(p=>({...p,rows:order.map(i=>p.rows[i])}))];
    const closed=expected([...outer,...inner,...rim]);
    assert.deepEqual(await bindings(read(id)),closed);
    const undo=travel(id,edited.revision,'undo');
    assert.deepEqual(await bindings(read(id)),original);
    travel(id,undo.revision,'redo');
    assert.deepEqual(await bindings(read(id)),closed);
    const reopened=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',
      "import {read} from './store.mjs'; console.log(JSON.stringify(read(process.argv[1])))",id],
      {cwd:path.resolve(import.meta.dirname,'..'),encoding:'utf8'}));
    assert.deepEqual(await bindings(reopened),closed);
    const revise=changes=>editProjectMesh(read(id),{revision:read(id).revision,index:0,operation:{...op,...changes}});
    await revise({rim:false});
    assert.deepEqual(await bindings(read(id)),expected([...outer,...inner]));
    await revise({mm:4});
    assert.deepEqual(await bindings(read(id)),closed);
    await revise({disabled:true});
    assert.deepEqual(await bindings(read(id)),expected(outer));
    await revise({disabled:false});
    assert.deepEqual(await bindings(read(id)),closed);
    const innerRim=rim.flatMap((_,i)=>i%4?[]:rim.slice(i,i+4).reverse());
    const resultMesh=unpack(await fs.readFile(read(id).source.reviewSource));
    const part=resultMesh.doc.meshes[resultMesh.doc.nodes[1].mesh].primitives[0];
    const ids=rows(resultMesh,part.indices,'SCALAR',true);
    for(const [type,selected,order] of [
      ['normalsInside',Array.from({length:ids.length/3},(_,i)=>i),[...inner,...outer,...innerRim]],
      ['triangulateFaces',[4],[...outer,...inner,...Array.from(ids.slice(12,18),i=>rim[i-12]),...rim.slice(4)]]
    ]){
      const next=await editProjectMesh(read(id),{revision:read(id).revision,operation:{type,node:1,...parts(selected)}});
      const target=expected(order)[2];
      assert.deepEqual(await bindings(read(id)),closed.map((p,i)=>i===2?target:p),type);
      travel(id,next.revision,'undo');
    }
    const changed=commit(id,read(id).revision,next=>{
      next.paint.animation.bones[0].bindings.Right.weights[12]=.4;
      return next;
    },'独立绘制封边权重');
    await assert.rejects(revise({rim:false}),/独立的蒙皮权重/);
    assert.equal(read(id).revision,changed.revision);
    assert.equal(read(id).paint.animation.bones[0].bindings.Right.weights[12],.4);
    travel(id,changed.revision,'undo');
    const stack=action=>editProjectMesh(read(id),{revision:read(id).revision,stack:{action,index:0,node:1,to:0}});
    const doubled=await stack('duplicate');
    assert.deepEqual(await bindings(read(id)),expected([...outer,...inner,...rim,...inner,...outer,...innerRim]));
    travel(id,doubled.revision,'undo');
    await stack('link');
    const linked=rows=>[...rows.slice(2).map(p=>({...p,name:'Left'})),...rows.slice(2)];
    assert.deepEqual(await bindings(read(id)),linked(closed));
    await revise({rim:false});
    assert.deepEqual(await bindings(read(id)),linked(expected([...outer,...inner])));
  }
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
    const normal=await editProjectMesh(read(id),{revision:read(id).revision,beforeModifiers:true,
      operation:{type:'setNormals',node:1,primitive:0,axis:[0,0,1],triangles:[0]}});
    assert.deepEqual(await bindings(read(id)),expected);
    travel(id,normal.revision,'undo');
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

  for(const node of [0,1]){
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Join'});
    const before=read(id),original=await bindings(before);
    const applied=await editProjectMesh(before,{revision:before.revision,operation:{type:'applyTransform',node,nodes:[node],mode:'all'}});
    const previous=await bindings(read(id));
    const operation={type:'joinObjects',node,nodes:[0,1]};
    const edited=await editProjectMesh(read(id),{revision:applied.revision,operation});
    const active=node?'Right':'Left';
    const expected=[...previous.filter(p=>p.name===active),...original.filter(p=>p.name!==active)
      .map(p=>({name:active,rows:[2,1,0,4,2,3].map(i=>p.rows[i])}))];
    assert.deepEqual(await bindings(read(id)),expected);
    assert.deepEqual(read(id).paint.animation.tracks,before.paint.animation.tracks);
    const exportData=JSON.parse(await (await writeMotion(read(id).paint.animation,'gltf',await rig(read(id)))).text());
    assert.equal(exportData.meshes.length,4);
    assert(exportData.meshes.every(m=>m.primitives[0].targets.length===2));
    const undo=travel(id,edited.revision,'undo');
    assert.deepEqual(await bindings(read(id)),previous);
    travel(id,undo.revision,'redo');
    assert.deepEqual(await bindings(read(id)),expected);
    await editProjectMesh(read(id),{revision:read(id).revision,operation:{type:'separateLoose',node}});
    const reopened=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',
      "import {read} from './store.mjs'; console.log(JSON.stringify(read(process.argv[1])))",id],
      {cwd:path.resolve(import.meta.dirname,'..'),encoding:'utf8'}));
    const split=expected.map((p,i)=>({...p,name:i<2?active:active+'.001'}));
    assert.deepEqual(await bindings(reopened),split);
    assert.deepEqual(reopened.paint.animation.tracks,before.paint.animation.tracks);
    const output=JSON.parse(await (await writeMotion(reopened.paint.animation,'gltf',await rig(reopened))).text());
    assert(output.meshes.every(m=>m.primitives[0].targets.length===1));
  }

  {
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Mixed'});
    const prepared=commit(id,read(id).revision,next=>{
      for(const [i,b] of next.paint.animation.bones.entries()){
        b.weights={};b.weight=i ? .75 : .25;delete b.bindings;
      }
      return next;
    },'仅选中第一个物体绑定权重');
    await editProjectMesh(read(id),{revision:prepared.revision,operation:{type:'joinObjects',node:1,nodes:[0,1]}});
    const meshes=(await rig(read(id))).meshes;
    assert(meshes.slice(0,2).every(m=>m.weights.every(row=>row.length===1&&row[0][0]===null)));
    assert(meshes.slice(2).every(m=>m.weights.every(row=>row.length===2&&row.every(([id])=>id))));
    assert(read(id).paint.animation.bones.every(b=>b.object==='Right'&&b.weight===0));
  }

  for(const type of ['separateMaterial','separateFaces','duplicateFaces','duplicateObjects']){
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:type});
    const before=read(id),original=await bindings(before);
    const operation={type,node:1,nodes:[1]};
    if(type.endsWith('Faces'))operation.parts=[{primitive:0,selected:[1]}];
    const edited=await editProjectMesh(before,{revision:before.revision,operation});
    const after=read(id),actual=await bindings(after);
    const owner='Right.001',indices=[0,1,2,3,2,4];
    const part=(p,ids=indices,name='Right')=>({name,rows:ids.map(i=>original[p].rows[i])});
    const expected=type==='separateMaterial'?[part(2),part(3,indices,owner)]:
      type==='separateFaces'?[part(2,[0,1,2]),part(3),part(2,[3,2,4],owner)]:
      type==='duplicateFaces'?[part(2,[...indices,3,2,4]),part(3)]:
      [...original.slice(2),...original.slice(2).map(p=>({...p,name:owner}))];
    assert.deepEqual(actual,[...original.slice(0,2),...expected]);
    const animation=after.paint.animation;
    assert.equal(animation.shapes.length,type==='duplicateFaces'?2:3);
    for(const shape of animation.shapes){
      const track=animation.tracks.find(t=>t.kind==='shape'&&t.target===shape.id);
      assert.ok(track);
      assert.deepEqual(track.keys,before.paint.animation.tracks.find(t=>t.kind==='shape').keys);
    }
    const exported=JSON.parse(await (await writeMotion(animation,'gltf',await rig(after))).text());
    assert(exported.meshes.every(m=>m.primitives[0].targets.length===1));
    const undo=travel(id,edited.revision,'undo');
    assert.deepEqual(await bindings(read(id)),original);
    travel(id,undo.revision,'redo');
    assert.deepEqual(await bindings(read(id)),actual);
  }

  {
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Materials'});
    const before=read(id),original=await bindings(before);
    const operation={type:'assignMaterial',node:1,mode:'new',name:'Trim',color:'#103789',parts:[{primitive:0,selected:[1]}]};
    const edited=await editProjectMesh(before,{revision:before.revision,operation});
    const assigned=[...original,original[2]];
    assert.deepEqual(await bindings(read(id)),assigned);
    const array=await editProjectMesh(read(id),{revision:edited.revision,operation:{type:'array',node:1,primitive:0,axis:'X',count:2,mm:2000}});
    const twice=(p,order)=>({name:'Right',rows:[...order,...order].map(i=>original[p].rows[i])});
    assert.deepEqual(await bindings(read(id)),[...original.slice(0,2),twice(2,[0,1,2]),twice(3,[0,1,2,3,2,4]),twice(2,[3,2,4])]);
    const undo=travel(id,array.revision,'undo');
    assert.deepEqual(await bindings(read(id)),assigned);
    await editProjectMesh(read(id),{revision:undo.revision,operation:{type:'separateMaterial',node:1}});
    const part=(name,p,order)=>({name,rows:order.map(i=>original[p].rows[i])});
    const expected=[...original.slice(0,2),part('Right',2,[0,1,2]),part('Right.001',3,[0,1,2,3,2,4]),
      part('Right.002',2,[3,2,4])];
    assert.deepEqual(await bindings(read(id)),expected);
  }

  await fs.writeFile(file,riggedPanels([1,1,-2],true));
  for(const history of [false,true])for(const set of [0,1]){
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'UV'});
    if(history)await editProjectMesh(read(id),{revision:read(id).revision,operation:{type:'setOrigin',mode:'bounds',node:0,nodes:[0]}});
    const before=read(id),original=await bindings(before);
    if(set)await editProjectMesh(before,{revision:before.revision,operation:{type:'uvCopy',material:'A',set}});
    const source=read(id),prior=await bindings(source);
    const operation={type:'uvAtlas',method:'pack',material:'A',margin:4,rotate:false,set};
    const edited=await editProjectMesh(source,{revision:source.revision,operation});
    const expected=original.map((part,i)=>{
      if(i%2||history&&i===0)return part;
      return {...part,rows:(history?[0,1,2,3,2,4]:[0,1,2,3,4,2]).map(j=>part.rows[j])};
    });
    assert.deepEqual(await bindings(read(id)),expected);
    const undo=travel(id,edited.revision,'undo');
    assert.deepEqual(await bindings(read(id)),prior);
    travel(id,undo.revision,'redo');
    assert.deepEqual(await bindings(read(id)),expected);
  }
});
