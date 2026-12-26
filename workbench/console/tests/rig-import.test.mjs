import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {writeMotion} from '../public/animation-exchange.mjs';
import {bindData} from '../public/animation-rig-data.mjs';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';
import {rows,unpack,writer} from '../mesh-glb.mjs';
import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';

const key=(frame,...values)=>({frame,values,interpolation:'linear'});

test('角色导入后保存重开，保留父子骨骼、蒙皮、形态键与两个动作的逐帧姿态',async t=>{
  await using tmp=await createTestRun('rig-import-');
  const geometry=new T.BoxGeometry();
  if(process.env.M01_RIG_SOURCE){
    const file=unpack(await fs.readFile(process.env.M01_RIG_SOURCE));
    const part=file.doc.meshes[file.doc.nodes.find(n=>n.mesh!=null).mesh].primitives[0];
    for(const [attr,k,type] of [['POSITION','position','VEC3'],['TEXCOORD_0','uv','VEC2'],['NORMAL','normal','VEC3']]){
      geometry.setAttribute(k,new T.Float32BufferAttribute(rows(file,part.attributes[attr],type).flat(),type==='VEC3'?3:2));
    }
    geometry.setIndex(rows(file,part.indices,'SCALAR',true));
    t.diagnostic('M-01 vertices '+geometry.attributes.position.count);
  }
  const mesh=new T.Mesh(geometry);
  mesh.name='Keel';mesh.userData.modelingObject=0;
  const clip={start:1,end:7,fps:24,
    bones:[{id:'a',name:'Shoulder',object:'Keel',head:[0,0,0],tail:[1,0,0],weight:.75},
      {id:'b',name:'Elbow',object:'Keel',head:[1,0,0],tail:[2,0,0],weight:.25,parent:'a'}],
    shapes:[{id:'s',name:'Blink',object:'Keel',deltas:{0:[.1,0,0]}}],
    tracks:[{kind:'bone',target:'a',keys:[key(1,0,0,0,0,0,0),key(7,1,0,0,10,0,40)]},
      {kind:'bone',target:'b',keys:[key(1,0,0,0,0,0,0),key(7,0,0,.2,0,35,0)]},
      {kind:'shape',target:'s',keys:[key(1,0),key(7,1)]}],
    clips:[{name:'Start',start:1,end:3},{name:'End',start:4,end:7}]};
  const exported=JSON.parse(await (await writeMotion(clip,'gltf',bindData(mesh,clip))).text());
  const gltf=path.join(tmp.path,'rig.gltf');
  await fs.writeFile(gltf,JSON.stringify(exported));
  const bin=Buffer.from(exported.buffers[0].uri.split(',')[1],'base64');
  delete exported.buffers[0].uri;
  const input=path.join(tmp.path,'rig.glb');
  await fs.writeFile(input,writer(exported,bin).finish());
  process.env.ARACHNE_DATA_DIR=tmp.path;process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  const {importModelProject}=await import('../model-registration.mjs');
  const {read}=await import('../store.mjs');
  const load=async()=>importModelProject(input,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'test rig'});
  const created=await load();
  const actual=read(created.id).paint.animation;
  assert.deepEqual(actual.clips,clip.clips);
  assert.equal(actual.bones[1].parent,actual.bones[0].id);
  assert.equal(actual.bones[0].weights[0],.75);
  assert.equal(actual.bones[1].weights[0],.25);
  assert.equal(actual.shapes[0].name,'Blink');
  assert.ok(Math.abs(actual.shapes[0].deltas[0][0]-.1)<1e-6);
  for(let frame=1;frame<=7;frame++){
    const a=sampleAnimation(clip,frame),b=sampleAnimation(actual,frame);
    const pose=items=>items.flatMap(p=>p.kind==='bone'?p.matrix.flat():p.values);
    const expected=pose(a),got=pose(b);
    assert.equal(got.length,expected.length);
    expected.forEach((v,i)=>assert.ok(Math.abs(v-got[i])<1e-5,'frame '+frame+' '+v+' vs '+got[i]));
  }
  const embedded=await importModelProject(gltf,await fs.mkdtemp(tmp.path+'/json-'),'gltf',{name:'embedded',attachments:[]});
  assert.deepEqual(read(embedded.id).paint.animation,actual);
  const again=JSON.parse(await (await writeMotion(actual,'gltf',bindData(mesh,actual))).text());
  assert.equal(again.skins[0].joints.length,2);
  assert.equal(again.animations.length,2);
  // A shared inverse-bind accessor may include a longer skeleton's tail.
  const extended=structuredClone(exported),out=writer(extended,bin);
  const inverse=extended.accessors[extended.skins[0].inverseBindMatrices];
  const view=extended.bufferViews[inverse.bufferView],start=(view.byteOffset??0)+(inverse.byteOffset??0);
  const matrices=bin.subarray(start,start+inverse.count*64);
  inverse.bufferView=out.append(Buffer.concat([matrices,matrices.subarray(0,64)]));
  inverse.byteOffset=0;
  inverse.count=3;
  await fs.writeFile(input,out.finish());
  assert.deepEqual(read((await load()).id).paint.animation,actual);
  inverse.count=1;
  await fs.writeFile(input,out.finish());
  await assert.rejects(load(),/绑定/);
  // A sparse shape may be entirely zero except for one edited vertex, or
  // replace individual rows of an existing dense displacement stream.
  const sparseShape=async (indices,base=false,width=1)=>{
    const src=structuredClone(exported),out=writer(src,bin);
    const a=src.accessors[src.meshes[0].primitives[0].targets[0].POSITION];
    const offset=(src.bufferViews[a.bufferView].byteOffset??0)+(a.byteOffset??0);
    const values=Buffer.alloc(4+indices.length*12);
    bin.copy(values,4+(indices.length-1)*12,offset,offset+12);
    if(!base){delete a.bufferView;delete a.byteOffset;}
    const ids=Buffer.alloc((indices.length+1)*width);
    indices.forEach((id,i)=>ids.writeUIntLE(id,(i+1)*width,width));
    a.sparse={count:indices.length,
      indices:{bufferView:out.append(ids),componentType:({1:5121,2:5123,4:5125})[width],byteOffset:width},
      values:{bufferView:out.append(values),byteOffset:4}};
    await fs.writeFile(input,out.finish());
    return read((await load()).id).paint.animation;
  };
  assert.deepEqual(await sparseShape([0]),actual);
  const sparse=unpack(await fs.readFile(input));
  sparse.doc.buffers[0].uri='data:application/octet-stream;base64,'+sparse.bin.toString('base64');
  await fs.writeFile(gltf,JSON.stringify(sparse.doc));
  const linked=await importModelProject(gltf,await fs.mkdtemp(tmp.path+'/sparse-'),'gltf',{name:'sparse',attachments:[]});
  assert.deepEqual(read(linked.id).paint.animation,actual);
  const replaced=await sparseShape([1],true,2);
  assert.deepEqual(replaced.shapes[0].deltas,{0:actual.shapes[0].deltas[0],1:actual.shapes[0].deltas[0]});
  const moved=await sparseShape([0,1],true,4);
  assert.deepEqual(moved.shapes[0].deltas,{1:actual.shapes[0].deltas[0]});
  for(const invalid of [[0,0],[2,1],[geometry.attributes.position.count]])
    await assert.rejects(sparseShape(invalid,false,4),/形态键|绑定/);
  const multi=structuredClone(exported);
  const panel=structuredClone(multi.meshes[0].primitives[0]);
  delete panel.targets;
  delete panel.attributes.JOINTS_0;
  delete panel.attributes.WEIGHTS_0;
  const panelMesh=multi.meshes.push({name:'Panel',primitives:[panel]})-1;
  const panelNode=multi.nodes.push({name:'Panel',mesh:panelMesh})-1;
  multi.scene=multi.scenes.push({nodes:[panelNode]})-1;
  await fs.writeFile(input,writer(multi,bin).finish());
  const staticDoc=read((await load()).id);
  assert.ok(!staticDoc.paint.animation?.bones?.length);
  const saved=unpack(await fs.readFile(staticDoc.source.reviewSource));
  assert.equal(saved.doc.nodes[saved.doc.scenes[saved.doc.scene].nodes[0]].name,'Panel');
  assert.equal(saved.doc.skins[0].joints.length,2);
  assert.equal(saved.doc.animations.length,2);
  const attr=exported.meshes[0].primitives[0].attributes;
  bin.writeUInt16LE(60000,exported.bufferViews[exported.accessors[attr.JOINTS_0].bufferView].byteOffset);
  await fs.writeFile(input,writer(exported,bin).finish());
  await assert.rejects(load(),/权重/);
});
