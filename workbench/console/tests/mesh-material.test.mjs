import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMesh} from '../hard-surface.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {unpack,rows,loadPart} from '../mesh-glb.mjs';
import {tileTransferPlan} from '../uv-tile-transfer.mjs';
import {copyMaterialUsers} from '../model-registration.mjs';

const edit=(bytes,options)=>evaluateMesh(bytes,{operation:{type:'assignMaterial',node:0,nodes:[0],...options}});
const parts=[{primitive:0,selected:[0]}];

test('face assignment preserves shared vertex channels, polygon identity and original texture coordinates',async()=>{
  const raw=await primitiveGlb('cube'),before=unpack(raw);
  const {bytes,selection}=await edit(raw,{parts,mode:'new',name:'门板',color:'#ff8000'});
  const file=unpack(bytes),[original,added]=file.doc.meshes[0].primitives;
  assert.deepEqual(original.attributes,before.doc.meshes[0].primitives[0].attributes);
  assert.deepEqual(added.attributes,original.attributes);
  assert.equal(file.doc.materials[added.material].name,'门板');
  const rgb=file.doc.materials[added.material].pbrMetallicRoughness.baseColorFactor;
  assert.ok(Math.abs(rgb[1]-.21586)<.0001&&rgb[0]===1&&rgb[2]===0);
  assert.deepEqual(rows(file,added.indices,'SCALAR'),rows(before,before.doc.meshes[0].primitives[0].indices,'SCALAR').slice(0,6));
  assert.equal(loadPart(file,0,0,true).faces.size,5);
  assert.equal(loadPart(file,0,1,true).faces.size,1);
  assert.deepEqual(selection.parts,[{primitive:1,triangles:[0,1]}]);
  const repaint=await edit(bytes,{parts:[{primitive:1,selected:[0]}],mode:'existing',name:before.doc.materials[0].name});
  const final=unpack(repaint.bytes);
  assert.deepEqual(final.doc.meshes[0].primitives.map(p=>p.material),[0,0]);
  await assert.rejects(edit(bytes,{mode:'new',name:'门板',color:'#ff0000'}),/已存在/);
  await assert.rejects(edit(bytes,{mode:'existing',name:'缺失'}),/不存在/);
});
test('independent copies follow the chosen object only and clone texture edits without sharing mutable data',async()=>{
  const cube=await primitiveGlb('cube'),base=unpack(cube).doc.materials[0].name;
  const copy=await evaluateMesh(cube,{operation:{type:'duplicateObjects',node:0,nodes:[0],offset:[3,0,0]}});
  const unique=await edit(copy.bytes,{node:1,nodes:[1],mode:'copy'});
  const {doc}=unpack(unique.bytes);
  assert.deepEqual(doc.nodes.map(n=>doc.meshes[n.mesh].primitives[0].material),[0,1]);
  const name=base+'.001';
  assert.deepEqual(unique.materialCopies,[{source:base,name}]);
  const project={source:{material:base},paint:{base:{color:'#222222'},baseChannels:{metallic:false},layers:[{id:'A',values:{color:'#abcdef'}}],
    textureLayout:{[base]:{size:2048,tiles:[{number:1002,color:'#112233',maps:{roughness:{color:'#555555'}}}]}},
    uvTransfers:[{material:base,from:'a',to:'b',layers:[{id:'A'}]}],materialGraph:{nodes:[]}}};
  copyMaterialUsers(project,unique.materialCopies);
  const slot=project.paint.textureSets[name];
  assert.deepEqual(slot.layers,project.paint.layers);
  assert.equal(slot.baseChannels.metallic,false);
  const layouts=project.paint.textureLayout;
  assert.deepEqual(layouts[name],layouts[base]);
  layouts[name].tiles[0].maps.roughness.color='#ffffff';
  assert.equal(layouts[base].tiles[0].maps.roughness.color,'#555555');
  layouts.other={size:512,tiles:[]};
  assert.throws(()=>copyMaterialUsers(project,[{source:base,name:'other'}]),/已占用/);
  assert.equal(layouts.other.size,512);
  slot.layers[0].values.color='#000000';slot.materialGraph.nodes.push(1);
  assert.equal(project.paint.layers[0].values.color,'#abcdef');
  assert.equal(project.paint.materialGraph.nodes.length,0);
  assert.equal(project.paint.uvTransfers[1].material,name);
  assert.notEqual(project.paint.uvTransfers[1].layers,project.paint.uvTransfers[0].layers);
});
test('assignment after an edit survives a second stack replay and keeps previously split slots',async()=>{
  const cube=await primitiveGlb('cube');
  const inset=await evaluateMesh(cube,{operation:{type:'inset',node:0,triangles:[0],mm:90}});
  const next=await edit(inset.bytes,{mode:'new',name:'盖板',color:'#354672',parts});
  const other=await edit(next.bytes,{mode:'copy',source:'盖板'});
  const f=unpack(other.bytes),slots=f.doc.meshes[f.doc.nodes[0].mesh].primitives;
  assert.equal(slots.length,2);
  assert.deepEqual(slots.map(p=>p.material),[0,2]);
  assert.equal(f.doc.materials[2].name,'盖板.001');
  assert.equal(loadPart(f,0,0,true).faces.size+loadPart(f,0,1,true).faces.size,loadPart(unpack(inset.bytes),0,0,true).faces.size);
});

test('material copies never endorse damaged tile history or duplicate PNG data',()=>{
  const id='a'.repeat(64),base='Shell',name='Shell.001',side=512;
  const damaged={tileMaterial:base,tile:1001,side,from:'bad',at:'b'.repeat(64),
    current:[id],assets:[id],checksum:'0'.repeat(64)};
  const project={source:{material:base},paint:{
    assets:{[id]:{id,file:'paint-'+id+'.png',width:side,height:side}},
    textureLayout:{[base]:{size:side,tiles:[{number:1001,asset:id}]}},
    uvTransfers:[damaged],
  }};
  copyMaterialUsers(project,[{source:base,name}]);
  assert.equal(project.paint.uvTransfers[0].checksum,'0'.repeat(64));
  assert.deepEqual(Object.keys(project.paint.assets),[id]);
  const plan=tileTransferPlan(project,{type:'uvEdit',material:name,keepPaint:true});
  assert.match(plan.warning,/记录不完整/);
  assert.deepEqual(plan.groups,[{indices:[0]}]);
});

test('independent material copies leave the original nested instances linked and keep resource references',()=>{
  const layers=[
    {kind:'group',id:'g',instanceId:'finish'},
    {kind:'fill',id:'f',parentId:'g',instanceId:'linked',materialId:'library',documentMaps:{color:'art'},mask:'mask'}
  ];
  const expected=structuredClone(layers);
  const project={source:{material:'Shell'},paint:{layers,textureSets:{Trim:{layers:structuredClone(layers)}}}};
  copyMaterialUsers(project,[{source:'Shell',name:'A'},{source:'Trim',name:'B'}]);
  assert.deepEqual(project.paint.layers,expected);
  assert.deepEqual(project.paint.textureSets.Trim.layers,expected);
  for(const name of ['A','B']){
    const copy=project.paint.textureSets[name].layers;
    assert.deepEqual(copy,expected.map(({instanceId,...layer})=>layer));
    copy[1].documentMaps.color='independent';
  }
  assert.deepEqual(project.paint.layers,expected);
  assert.deepEqual(project.paint.textureSets.Trim.layers,expected);
});
