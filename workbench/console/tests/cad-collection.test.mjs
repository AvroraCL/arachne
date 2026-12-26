import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createTestRun} from './test-run-directory.mjs';
import {evaluateMesh} from '../hard-surface.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {unpack,loadPart,triangles} from '../mesh-glb.mjs';

const tmp=await createTestRun('cad-collection-');
after(()=>tmp[Symbol.asyncDispose]());
process.env.ARACHNE_DATA_DIR=tmp.path;process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {readDesign}=await import('../extension-design.mjs');

test('CAD preflight uses the union of all hidden tools for collection booleans',async()=>{
  let bytes=await primitiveGlb('cube');
  for(const x of [-1.5,1.5]){
    bytes=(await evaluateMesh(bytes,{operation:{type:'addPrimitive',shape:'cube',position:[x,0,0]}})).bytes;
  }
  for(const [type,expected] of [['difference',4],['union',20],['intersection',4]]){
    const result=await evaluateMesh(bytes,{operation:{type,node:0,cutter:1,cutters:[1,2]}});
    const file=unpack(result.bytes);
    assert.deepEqual(file.doc.scenes[0].nodes,[0]);
    let volume=0;
    for(const face of loadPart(file,0).faces.values())for(const [a,b,c] of triangles(face))
      volume+=face[a].p.dot(face[b].p.clone().cross(face[c].p))/6;
    assert.ok(Math.abs(volume-expected)<1e-5);
    const reviewSource=path.join(tmp.path,type+'.glb');
    await fs.writeFile(reviewSource,result.bytes);
    const design=await readDesign({source:{format:'glb',reviewSource}});
    assert.deepEqual(design.issues,[]);
    assert.deepEqual(design.parts.filter(p=>!design.tools.includes(p.node)).map(p=>p.node),[0]);
    // The boxes share the same YZ section. Evaluate the CAD Bridge's ordered
    // binary solid plan along X at the midpoint of each half-unit interval.
    let actual=0;
    for(let x=-2.25;x<2.5;x+=.5){
      const contains=new Map(design.parts.map(p=>[p.node,Math.abs(x-p.placement[0][3])<p.size[0]/2]));
      for(const op of design.operations){
        const a=contains.get(op.node),b=contains.get(op.cutter);
        contains.set(op.node,op.type==='union'?a||b:op.type==='difference'?a&&!b:a&&b);
      }
      if(contains.get(0))actual+=2;
    }
    assert.equal(actual,expected);
  }
});

test('verified CAD cylinders survive UV-only splits and parameter resizing without accepting moved seam vertices',async()=>{
  await using tmp=await createTestRun('cad-uv-');
  const {execFileSync}=await import('node:child_process');
  const {paintToolsExecutable}=await import('../paint-tools.mjs');
  const {rows,writer}=await import('../mesh-glb.mjs');
  const source=await primitiveGlb('cylinder'),original=unpack(source);
  const part=file=>file.doc.meshes[0].primitives[0];
  const positions=file=>rows(file,part(file).attributes.POSITION,'VEC3');
  const input=path.join(tmp.path,'source.glb'),output=path.join(tmp.path,'resized.glb');
  const edit=(file,request)=>JSON.parse(execFileSync(paintToolsExecutable(),['edit-project-parts',file,output],
    {input:JSON.stringify(request)}));
  const size=[.04,.01,.04],design={action:'design'},material=original.doc.materials[0].name;
  for(const angle of [60,1]){
    const operation={type:'uvAtlas',method:'unwrap',material,angle,margin:4,rotate:true};
    const {bytes}=await evaluateMesh(source,{operation});
    const split=unpack(bytes);
    assert.ok(positions(split).length>positions(original).length);
    await fs.writeFile(input,bytes);
    const report=edit(input,design);
    assert.deepEqual(report.issues,[]);
    assert.equal(report.parts.length,1);
    const changed=edit(input,{action:'resize',names:[report.parts[0].name],size});
    assert.deepEqual(changed.after.size,size);
    const next=unpack(await fs.readFile(output));
    assert.deepEqual(rows(next,part(next).indices,'SCALAR',true),rows(split,part(split).indices,'SCALAR',true));
    assert.deepEqual(rows(next,part(next).attributes.TEXCOORD_0,'VEC2'),rows(split,part(split).attributes.TEXCOORD_0,'VEC2'));
    assert.equal(positions(next).length,positions(split).length);
    assert.equal(rows(next,part(next).attributes.NORMAL,'VEC3').length,positions(next).length);
    assert.deepEqual(edit(output,design).parts[0].size,size);
    const groups=next.doc.accessors[part(next).attributes.POSITION].extras.arachneVertexGroups;
    assert.deepEqual(groups,split.doc.accessors[part(split).attributes.POSITION].extras.arachneVertexGroups);
    const rewired=unpack(bytes),tri=rows(rewired,part(rewired).indices,'SCALAR',true);
    const alternate=writer(rewired.doc,rewired.bin);
    [tri[0],tri[1]]=[tri[1],tri[0]];
    part(rewired).indices=alternate.attribute(tri,'SCALAR',5125);
    await fs.writeFile(input,alternate.finish());
    assert.equal(edit(input,design).parts.length,0);
    const stale=positions(next),out=writer(next.doc,next.bin);
    stale.at(-1)[0]+=.01;
    part(next).attributes.POSITION=out.attribute(stale.flat(),'VEC3',5126);
    await fs.writeFile(input,out.finish());
    assert.equal(edit(input,design).parts.length,0);
    await fs.unlink(output);
  }
});

test('CAD uses the verified scale and placement of nested parents, including moves before a boolean',async()=>{
  const {writer,worldMatrix}=await import('../mesh-glb.mjs');
  const {doc,bin}=unpack(await primitiveGlb('cube'));
  doc.nodes.push({name:'Group',children:[0]},{name:'Root',children:[1]});doc.scenes[0].nodes=[2];
  const source=writer(doc,bin).finish(),normal={type:'weightedNormals',node:0};
  const first=await evaluateMesh(source,{operation:normal});
  const inspect=async bytes=>{
    const reviewSource=path.join(tmp.path,'group.glb');
    await fs.writeFile(reviewSource,bytes);
    return readDesign({source:{format:'glb',reviewSource}});
  };
  const move=(bytes,x)=>{
    const {doc,bin}=unpack(bytes);
    doc.nodes[2].matrix=[2,0,0,0,0,1,0,0,0,0,1,0,x,0,0,1];
    return writer(doc,bin).finish();
  };
  const added=await evaluateMesh(first.bytes,{operation:{type:'addPrimitive',shape:'cube',position:[4.5,0,0]}},move(first.bytes,3));
  assert.equal(worldMatrix(unpack(added.bytes).doc,0).elements[12],3);
  const design=await inspect(added.bytes);
  assert.deepEqual(design.issues,[]);
  assert.deepEqual(design.parts[0].size,[4,2,2]);
  assert.equal(design.parts[0].placement[0][3],3);
  const cut=await evaluateMesh(added.bytes,{operation:{type:'difference',node:0,cutter:3}});
  const planned=await inspect(cut.bytes);
  assert.deepEqual(planned.issues,[]);
  assert.equal(planned.parts[0].placement[0][3],3);
  // The tool is outside the moved group. A fresh cut at the final placement
  // would remove a different region. Skip must never export the stale target.
  const moved=await evaluateMesh(cut.bytes,{operation:normal},move(cut.bytes,9));
  const rejected=await inspect(moved.bytes);
  assert.deepEqual(rejected.parts.filter(p=>!rejected.tools.includes(p.node)),[]);
  assert.equal(rejected.operations.length,0);
  assert.ok(rejected.issues.some(issue=>issue.node===0));
  const tampered=unpack(added.bytes);
  tampered.doc.asset.extras.arachneHardSurface.frames[0].changes[0].matrix[12]=0;
  const stale=await inspect(writer(tampered.doc,tampered.bin).finish());
  assert.deepEqual(stale.parts.map(p=>p.node),[3]);
  assert.ok(stale.issues.some(issue=>issue.node===0));

  // The base hierarchy still contains a hidden cutter after a common move.
  const tool=structuredClone(doc.nodes[0]);
  tool.name='Cutter';tool.translation=[1.5,0,0];tool.extras.arachnePart.id='c'.repeat(64);
  doc.nodes.push(tool);doc.nodes[1].children.push(3);
  const grouped=await evaluateMesh(writer(doc,bin).finish(),{operation:{type:'difference',node:0,cutter:3}});
  const together=await evaluateMesh(grouped.bytes,{operation:normal},move(grouped.bytes,9));
  const shared=await inspect(together.bytes);
  assert.deepEqual(shared.issues,[]);
  assert.deepEqual(shared.operations,[{type:'difference',node:0,cutter:3}]);
  assert.deepEqual(shared.parts.map(p=>p.placement[0][3]),[9,12]);
});
