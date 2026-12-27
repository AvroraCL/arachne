import assert from 'node:assert/strict';
import test from 'node:test';
import {guideTarget} from '../public/image-uv-guide.mjs';
import {imageDocumentOperation} from '../public/image-documents.mjs';
import {materialView} from '../public/material-focus.mjs';

test('a UV guide follows nested bindings and uses the active stack to resolve shared drawings',()=>{
  const paint={layers:[],imageDocuments:{},assets:{}};
  const doc={id:'sample',revision:1,source:{material:'Main'},paint};
  const edit=(action,extra)=>imageDocumentOperation(paint,{op:'image',action,documentId:'root',...extra});
  edit('create');
  edit('addLayer',{layerId:'ink',kind:'pixel'});
  edit('embedLayer',{layerId:'ink',newDocumentId:'inner'});
  edit('bind',{channel:'color',newLayerId:'graphic'});
  paint.textureSets={Trim:{layers:paint.layers},Metal:{layers:[]}};
  paint.layers=[];
  assert.equal(guideTarget(doc,'inner').name,'Trim');
  assert.equal(guideTarget(materialView(doc,'Metal'),'root').name,'Trim');
  paint.layers=structuredClone(paint.textureSets.Trim.layers);
  assert.equal(guideTarget(doc,'inner').name,'Main');
  assert.deepEqual(guideTarget(materialView(doc,'Trim'),'inner'),{primary:'Main',name:'Trim'});
  paint.layers=[];paint.textureSets.Trim.layers=[];
  assert.equal(guideTarget(materialView(doc,'Metal'),'root').name,'Metal');
  assert.equal(guideTarget(materialView(doc,'Unregistered',{base:{}}),'root').name,'Main');
});
