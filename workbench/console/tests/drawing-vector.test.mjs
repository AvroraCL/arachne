import test from 'node:test';
import assert from 'node:assert/strict';
import {planDrawingVector as plan} from '../public/uv-selection-geometry.mjs';
import {pathPatch,readPath} from '../public/chromove-vector.mjs';
import {booleanPlan} from '../public/drawing-vector.mjs';

test('SVG straight, quadratic and cubic handles survive conversion and path editing',()=>{
  const request={action:'convert',scale:1/16,offset:[.125,.25],closed:true,
    segments:[[[0,0],[3,6],[6,0]],[[6,0],[8,1],[8,3],[6,6]],[[6,6],[0,0]]]};
  const path=plan(request);
  assert.equal(path.anchors.length,3);
  assert.deepEqual(path.anchors[0],{point:[.125,.25],outgoing:[.125,.25]});
  assert.deepEqual(path.anchors[1].incoming,[-.125,.25]);
  assert.deepEqual(path.anchors[1].outgoing,[.125,.0625]);
  assert.deepEqual(path.anchors[2].incoming,[.125,-.1875]);
  assert.deepEqual(readPath(pathPatch(path,{fill:'#ff0000',stroke:null,strokeWidth:1})),path);
  assert.throws(()=>plan({...request,segments:[[[0,0],[1,0]],[[2,0],[3,0]]]}),/无效/);
  assert.throws(()=>plan({...request,segments:Array(257).fill([[0,0],[1,0]])}),/简化/);
});

function rectangle(id,x,y,w,h){
  const path={closed:true,anchors:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]].map(point=>({point}))};
  return {id,kind:'shape',visible:true,...pathPatch(path,{fill:'#123456',stroke:null,strokeWidth:1})};
}
function area(path){
  const points=path.anchors.map(a=>a.point);
  return Math.abs(points.reduce((sum,[x,y],i)=>{
    const [u,v]=points[(i+1)%points.length];
    return sum+x*v-y*u;
  },0)/2);
}
test('boolean uses stack order, creates editable contours and only hides originals',()=>{
  const layers=[rectangle('base',0,0,.5,.5),rectangle('clip',.25,0,.5,.5)];
  for(const [rule,total] of Object.entries({union:.375,difference:.125,intersect:.125,xor:.25})){
    const {operations,ids}=booleanPlan('doc',layers,['clip','base'],rule);
    assert.deepEqual(operations.slice(0,2).map(op=>op.patch),[{visible:false},{visible:false}]);
    assert.equal(operations.length,ids.length+2);
    assert.equal(operations.slice(2).reduce((sum,op)=>sum+area(readPath(op.patch)),0),total);
    if(rule==='difference')assert.ok(operations[2].patch.x<.25);
  }
  assert.ok(layers.every(l=>l.visible));
  assert.throws(()=>booleanPlan('doc',[layers[0],rectangle('clip',.1,.1,.1,.1)],['base','clip'],'difference'),/内孔/);
  assert.throws(()=>booleanPlan('doc',[layers[0],rectangle('clip',.8,.8,.1,.1)],['base','clip'],'intersect'),/为空/);
});
