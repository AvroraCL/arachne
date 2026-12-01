import test from 'node:test';
import assert from 'node:assert/strict';
import {canvasZoomPercent,canvasScale,zoomCanvas,resizeCanvas} from '../public/paint-canvas-navigation.mjs';
import {canvasWheelFactor,fitCanvasScale,fitOrientedCanvasRegion,renderCanvasPose,zoomCanvasPose} from '../public/uv-selection-geometry.mjs';

test('canvas percentages measure original 4K pixels rather than fitted viewport size',()=>{
  const viewport={width:1200,height:512};
  assert.equal(canvasZoomPercent({scale:1},viewport),12.5);
  assert.equal(canvasScale(100,viewport),8);
  assert.equal(canvasZoomPercent({scale:8},viewport),100);
  assert.equal(canvasScale(100,{width:0,height:0}),null);
});
test('zoom preserves the UV coordinate under the cursor, including clamp boundaries',()=>{
  const viewport={width:1200,height:512},point={x:925,y:140},pose={scale:1,x:47,y:-21};
  const coordinate=p=>[(point.x-viewport.width/2-p.x)/p.scale,(point.y-viewport.height/2-p.y)/p.scale];
  for(const factor of [1.25,.8,1e6,1e-6]){
    const result=zoomCanvas(pose,viewport,factor,point);
    coordinate(result).forEach((value,i)=>assert.ok(Math.abs(value-coordinate(pose)[i])<1e-9));
    assert.ok(canvasZoomPercent(result,viewport)>=1&&canvasZoomPercent(result,viewport)<=1600);
  }
  assert.deepEqual(zoomCanvas(pose,viewport,NaN,point),pose);
});
test('resizing a docked viewport keeps a fixed pixel zoom without changing the pan',()=>{
  const before={width:1200,height:512},after={width:400,height:700},pose={scale:8,x:25,y:-40};
  const resized=resizeCanvas(pose,before,after);
  assert.equal(canvasZoomPercent(resized,after),canvasZoomPercent(pose,before));
  assert.equal(resized.x,25);assert.equal(resized.y,-40);
  assert.deepEqual(resizeCanvas(pose,{width:0,height:0},after),pose);
});

test('fitting an asymmetric rotated selection centers its mirrored image coordinates',()=>{
  assert.equal(fitCanvasScale(2048,512,560,300,48),.25);
  const [zoom,pan]=fitOrientedCanvasRegion([180,80],[368,588],[60,-20],90,true,.03,16);
  assert.equal(zoom,3);
  assert.ok(Math.abs(pan[0]+60)<1e-9);
  assert.ok(Math.abs(pan[1]-180)<1e-9);
});

test('render comparison clips the handle at the current pan and scale',()=>{
  const fit=renderCanvasPose([800,400],500,360,null,[0,0],.75);
  assert.deepEqual(fit,{scale:.625,pan:[0,0],width:500,height:250,handle:{x:375,top:55,height:250,visible:true}});
  const crop=renderCanvasPose([800,400],500,360,1,[120,115],.5);
  assert.deepEqual(crop.handle,{x:370,top:95,height:265,visible:true});
  assert.equal(renderCanvasPose([800,400],500,360,1,[999,0],.5).handle.visible,false);
});

test('shared wheel zoom preserves the cursor anchor at scale limits and normalizes render wheel units',()=>{
  const [next,pan]=zoomCanvasPose(1,[20,-30],3,.01,1.6,100,-50);
  assert.equal(next,1.6);
  assert.deepEqual(pan,[-28,-18]);
  assert.equal(canvasWheelFactor(1,.0015,1,400,2),canvasWheelFactor(16,.0015,0,400,2));
  assert.equal(canvasWheelFactor(1,.0015,2,400,2),canvasWheelFactor(400,.0015,0,400,2));
  assert.ok(Math.abs(canvasWheelFactor(4000,.0015,0,400,2)-Math.exp(-2))<1e-14);
});
