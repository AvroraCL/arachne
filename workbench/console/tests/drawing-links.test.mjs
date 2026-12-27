import assert from 'node:assert/strict';
import test from 'node:test';
import {imageDocumentOperation as apply} from '../public/image-documents.mjs';
import {drawingUsage,forkDrawing} from '../public/drawing-links.mjs';
import {materialView} from '../public/material-focus.mjs';

function fixture(){
  const paint={layers:[],imageDocuments:{},assets:{}};
  const edit=(action,extra)=>apply(paint,{op:'image',action,documentId:'root',...extra});
  edit('create');
  edit('addLayer',{layerId:'ink',kind:'pixel'});
  edit('embedLayer',{layerId:'ink',newDocumentId:'inner'});
  edit('embedLayer',{layerId:'ink',newDocumentId:'middle'});
  edit('bind',{channel:'color',newLayerId:'shared'});
  edit('bind',{channel:'roughness',materialLayerId:'shared'});
  paint.textureSets={Trim:{layers:structuredClone(paint.layers)}};
  return {id:'sample',revision:1,source:{material:'Main'},paint};
}
const fork={documentId:'inner',materialLayerId:'shared',channel:'color',slot:'Trim',newDocumentId:'copy'};

test('report nested bindings in every slot regardless of active texture set',()=>{
  const doc=fixture(),view=materialView(doc,'Trim');
  for(const current of [doc,view]){
    const rows=drawingUsage(current,'inner').bindings;
    assert.equal(rows.length,4);
    assert.deepEqual(rows.map(b=>b.slot).sort(),['Main','Main','Trim','Trim']);
    assert.ok(rows.every(b=>b.via==='root'&&b.copies===3));
    assert.ok(drawingUsage(current,'root').bindings.every(b=>!b.via));
  }
});
test('fork only one binding, including all embedded sources and repeated instances',()=>{
  const doc=fixture(),p=doc.paint,root=p.imageDocuments.root;
  root.layers.push({...structuredClone(root.layers[0]),id:'again'});
  const before=structuredClone(p.imageDocuments);
  let i=0;
  forkDrawing(doc,fork,()=>('copy'+ ++i));
  const images=p.imageDocuments;
  assert.deepEqual(p.layers[0].documentMaps,{color:'root',roughness:'root'});
  assert.deepEqual(p.textureSets.Trim.layers[0].documentMaps,{color:'copy2',roughness:'root'});
  assert.deepEqual(images.copy2.layers.map(l=>l.embedded.documentId),['copy1','copy1']);
  assert.equal(images.copy1.layers[0].embedded.documentId,'copy');
  assert.equal(drawingUsage(doc,'copy').bindings.length,1);
  images.copy.layers[0].opacity=.25;
  for(const [id,image] of Object.entries(before))assert.deepEqual(images[id],image);
});
test('refuse stale, locked, shared-instance or colliding targets without partial copies',()=>{
  for(const patch of [{locked:true},{instanceId:'i'},{documentMaps:{}}]){
    const doc=fixture();
    Object.assign(doc.paint.textureSets.Trim.layers[0],patch);
    const before=structuredClone(doc);
    assert.throws(()=>forkDrawing(doc,fork,crypto.randomUUID));
    assert.deepEqual(doc,before);
  }
  const doc=fixture(),before=structuredClone(doc);
  assert.throws(()=>forkDrawing(doc,fork,()=>'root'));
  assert.deepEqual(doc,before);
});

test('fork retains only the active UV origin of the nested document, slot and channel',()=>{
  const doc=fixture();
  const change=(material,name='root')=>({
    material,layers:[{id:'shared',map_sources:{color:'@'+name,roughness:'@root'}}]
  });
  doc.paint.uvTransfers=[change('Main'),change('Trim'),change('Trim','other'),change('Trim'),change('Trim')];
  let i=0;
  forkDrawing(doc,fork,()=>('copy'+ ++i));
  assert.deepEqual(doc.paint.uvTransfers.map(c=>c.layers[0].map_sources.color),
    ['@root','@root','@other','@copy2','@copy2']);
  assert.ok(doc.paint.uvTransfers.every(c=>c.layers[0].map_sources.roughness==='@root'));
});
