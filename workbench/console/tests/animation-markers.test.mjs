import test from 'node:test';
import assert from 'node:assert/strict';
import {shiftMarkers,markerName,selectedColumns} from '../public/animation-markers.mjs';
import {frameOffsetText} from '../public/animation-navigation.mjs';

test('marker and key shifts share signed, bounded frame input and arrow nudging',()=>{
  assert.equal(frameOffsetText('','-',7),'-');
  assert.equal(frameOffsetText('-','3',0),'-3');
  assert.equal(frameOffsetText('-3','ArrowLeft',-3),'-4');
  assert.equal(frameOffsetText('-3','-',-3),'3');
  assert.equal(frameOffsetText('-3','Backspace',-3),'-');
  assert.equal(frameOffsetText('','ArrowRight',5),'6');
  assert.equal(frameOffsetText('-123456','7',-123456),null);
  assert.equal(frameOffsetText('12','.',12),null);
});

const markers=[{frame:0,name:'wide'},{frame:7,name:'close',bookmark:'focus',camera:[1,2,3]},{frame:9,name:'end'}];
test('retime adjacent cut markers together without mutating the original clip',()=>{
  const selected=new Set([7,9]);
  const moved=shiftMarkers(markers,selected,2);
  assert.deepEqual(moved.markers.map(m=>m.frame),[0,9,11]);
  assert.deepEqual(moved.selection,new Set([9,11]));
  assert.deepEqual(moved.markers[1],{...markers[1],frame:9});
  assert.deepEqual(shiftMarkers(markers,selected,-3,true).markers.map(m=>m.frame),[0,4,6,7,9]);
  assert.throws(()=>shiftMarkers(markers,selected,-7),/已有标记/);
  assert.throws(()=>shiftMarkers(markers,selected,2,true),/已有标记/);
  for(const n of [-9,99992,.5])assert.throws(()=>shiftMarkers(markers,selected,n));
  assert.throws(()=>shiftMarkers(markers,new Set([7,100]),1),/已变化/);
  assert.deepEqual(markers.map(m=>m.frame),[0,7,9]);
  assert.deepEqual(selected,new Set([7,9]));
});
test('marker names and inclusive column ranges match native timeline rules',()=>{
  const sel=new Set([9,0]),frames=[0,2,7,9,12];
  assert.deepEqual(frames.filter(selectedColumns(sel,false)),[0,9]);
  assert.deepEqual(frames.filter(selectedColumns(sel,true)),[0,2,7,9]);
  assert.equal(selectedColumns(new Set([0]),true),null);
  assert.equal(markerName('  镜头  '),'镜头');
  for(const name of ['   ','含\n换行','中'.repeat(342)])assert.throws(()=>markerName(name));
});
