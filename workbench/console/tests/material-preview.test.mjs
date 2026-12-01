import test from 'node:test';
import assert from 'node:assert/strict';
import {editMaterialRamp} from '../public/material-graph-edit.mjs';
import {defaultLibraryMaterial,makeNode} from '../public/material-graph.mjs';
import {materialThumbnail} from '../public/paint-library.mjs';

const blackToWhite={low:'#000000',high:'#ffffff',stops:[]};

test('ramp insertion preserves linear-light color and chooses the first widest interval',()=>{
  const first=editMaterialRamp(blackToWhite,{kind:'add'});
  assert.deepEqual(first,{...blackToWhite,stops:[{position:.5,color:'#bcbcbc'}]});
  assert.deepEqual(editMaterialRamp(first,{kind:'add'}).stops,[
    {position:.25,color:'#898989'},{position:.5,color:'#bcbcbc'},
  ]);
  assert.deepEqual(blackToWhite.stops,[]);
});

test('moving, removing and changing ramp colors preserve endpoints, order and the edited stop identity',()=>{
  const start={...blackToWhite,stops:[{position:.25,color:'#ff0000'},{position:.6,color:'#0000ff'}]};
  const moved=editMaterialRamp(start,{kind:'move',index:1,position:.8});
  assert.deepEqual(moved.stops,[{position:.6,color:'#0000ff'},{position:.8,color:'#ff0000'}]);
  for(const position of [0,1,.6,NaN]){
    assert.equal(editMaterialRamp(start,{kind:'move',index:1,position}),null);
  }
  assert.equal(editMaterialRamp(start,{kind:'remove',index:0}),null);
  assert.deepEqual(editMaterialRamp(moved,{kind:'remove',index:1}).stops,[{position:.8,color:'#ff0000'}]);
  assert.deepEqual(editMaterialRamp(start,{kind:'color',index:3,color:'#445566'}),{...start,high:'#445566'});
});

test('material thumbnails follow reroutes to the PBR color image and keep their swatch fallback',()=>{
  const graph=defaultLibraryMaterial({color:'#d05020'});
  assert.deepEqual(materialThumbnail(graph),{color:'#d05020',asset:null});
  const image=makeNode('image',0,50,'image'),asset='a'.repeat(64);
  image.params.asset=asset;
  graph.nodes.push(image,makeNode('reroute',90,50,'relay'),makeNode('reroute',140,50,'relay-two'));
  const edge=(from,output,to,input)=>({from:{node:from,port:output},to:{node:to,port:input}});
  graph.links.push(edge('image','color','relay','input'),edge('relay','output','relay-two','input'),edge('relay-two','output','pbr','color'));
  assert.deepEqual(materialThumbnail(graph),{color:'#d05020',asset});
  graph.links[1]=edge('relay-two','output','relay','input');
  assert.deepEqual(materialThumbnail(graph),{color:'#d05020',asset:null});
});
