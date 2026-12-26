import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectDependencies} from '../public/project-dependencies.mjs';
import {materialView} from '../public/material-focus.mjs';

const scene={objectSlots:[{nodeIndex:0,name:'Keel',slots:['A','A']},{nodeIndex:2,name:'Top',slots:['B']}]};
const asset='image-1';
const paint={assets:{[asset]:{name:'编号.png'}},objectNames:{Keel:'底盘',Top:'底盘'},
  layers:[{name:'编号',id:'label',mask:asset,materialId:'metal'}],
  materials:{metal:{name:'钢',graph:{nodes:[{type:'image',id:'n',params:{asset}}]}}},
  textureSets:{B:{layers:[]}},textureLayout:{B:{tiles:[{asset,number:1001}]}},
  animation:{tracks:[{kind:'object',target:'Keel'},{kind:'opacity',target:'label'}],
    drivers:[{kind:'material',target:'B',sourceKind:'object',source:'Keel'}]}};
const doc={source:{material:'A'},paint};

test('dependency directions agree across material focus, duplicate labels, shared images and animation',()=>{
  const snapshot=structuredClone(doc);
  const graph=inspectDependencies(materialView(doc,'B'),scene);
  assert.deepEqual(graph,inspectDependencies(doc,scene));
  assert.deepEqual(doc,snapshot);
  assert.equal(graph.missing,0);
  const {rows}=graph;
  const row=(kind,id)=>rows.find(r=>r.kind===kind&&r.id===id);
  assert.equal(row('object','0').uses.length,1);
  assert.equal(row('object','0').users.length,2);
  assert.equal(row('object','2').users.length,0);
  assert.equal(row('image',asset).users.length,3);
  for(const [i,r] of rows.entries())for(const [j,via] of r.uses)
    assert.ok(rows[j].users.some(([user,label])=>user===i&&via===label));
});

test('dangling resources stay inspectable, including missing action and linked project targets',()=>{
  const broken=structuredClone(doc);
  broken.paint.assets={};
  broken.paint.animation.actions=[{name:'旧动作',track:{kind:'object',target:'Gone'}}];
  broken.paint.assetLinks=[{kind:'material',id:'ref',target:'A',label:'外部 / A',source:'old',revision:1}];
  const missing=inspectDependencies(broken,scene).rows.filter(r=>r.missing);
  assert.deepEqual(missing.map(r=>r.kind).sort(),['external','image','object']);
  assert.ok(missing.every(r=>r.users.length>0));
  const updated=inspectDependencies(broken,scene,[{id:'old',revision:2}]);
  assert.equal(updated.missing,2);
  assert.match(updated.rows.find(r=>r.kind==='external').name,/源有更新/);
});
