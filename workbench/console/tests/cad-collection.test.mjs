import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createTestRun} from './test-run-directory.mjs';
import {evaluateMesh} from '../hard-surface.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {unpack,loadPart,triangles} from '../mesh-glb.mjs';

test('CAD preflight uses the union of all hidden tools for collection booleans',async()=>{
  await using tmp=await createTestRun('cad-collection-');
  process.env.ARACHNE_DATA_DIR=tmp.path;process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  const {readDesign}=await import('../extension-design.mjs');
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
