import test from 'node:test';
import assert from 'node:assert/strict';
import {dragNodePositions,fitNodeView,marqueeNodeView,nearestNodePort,nodeViewPoint} from '../public/uv-selection-geometry.mjs';

const xy=(x,y)=>({x,y});

test('node marquee preserves graph order, overlap, and the narrow width of reroutes',()=>{
  const boxes=[
    {x:10,y:10,height:40,type:'value'},
    {x:240,y:10,height:20,type:'reroute'},
    {x:40,y:100,height:100,type:'pbr'},
  ];
  assert.deepEqual(marqueeNodeView(boxes,xy(250,50),xy(170,14)),{rect:[170,14,80,36],indices:[0,1]});
  assert.deepEqual(marqueeNodeView(boxes,xy(260,10),xy(285,30)),{rect:[260,10,25,20],indices:[]});
});

test('node framing centers the selection and revealing a new group keeps its zoom',()=>{
  const boxes=[{x:-40,y:35,height:80,type:'value'},{x:340,y:55,height:20,type:'reroute'}];
  assert.deepEqual(fitNodeView(boxes,400,300,{x:0,y:0,scale:1}),{x:72,y:90,scale:.8});
  assert.deepEqual(fitNodeView(boxes,300,280,{x:0,y:80,scale:.75},true),{x:46,y:80,scale:.75});
  assert.deepEqual(nodeViewPoint(122,130,{x:42,y:50,scale:.5}),{x:160,y:160});
});

test('node group drag uses a shared snapped delta and preserves half-step rounding at negative coordinates',()=>{
  const nodes=[{position:[10,20]},{position:[240,-30]}];
  assert.deepEqual(dragNodePositions(nodes,xy(0,0),xy(27,-10),true),[[30,20],[260,-30]]);
  assert.deepEqual(dragNodePositions(nodes,xy(0,0),xy(27,-10.01),true),[[30,0],[260,-50]]);
  assert.deepEqual(dragNodePositions(nodes,xy(12,4),xy(.5,7.5),false),[[-1,24],[229,-26]]);
});

test('port proximity ignores hidden boxes, uses the original tie order and excludes the radius boundary',()=>{
  const ports=[
    {x:6,y:0,width:0,height:6},
    {x:0,y:0,width:6,height:6},
    {x:6,y:0,width:6,height:6},
  ];
  assert.equal(nearestNodePort(ports,6,3),1);
  assert.equal(nearestNodePort(ports,9,18.9),2);
  assert.equal(nearestNodePort(ports,9,19),-1);
  assert.equal(nearestNodePort([],6,3),-1);
});
