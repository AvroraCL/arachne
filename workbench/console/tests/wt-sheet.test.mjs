import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import '../public/wt-sheet-render.mjs';
import {sheetRole,sheetScene,sheetView,faceAspect,arrange,planTriplet,crossCheck,sharedBands,
  KEEP,TRACK,HARDWARE,WHEEL,GUN,PANEL} from '../public/wt-sheet-plan.mjs';
const wasm=await WebAssembly.compile(await readFile(new URL('../public/chromove-dds.wasm',import.meta.url)));
const plate=(id,x,z,width,material='paint')=>({
  id,name:'plate'+id,material,
  positions:[x,0,z,x+width,0,z,x+width,1,z,x,1,z],indices:new Uint32Array([0,1,2,0,2,3])
});
function setup(meshes,keep=[]){
  const e=new WebAssembly.Instance(wasm).exports;
  const scene=sheetScene(e,{geometry:(_,visit)=>meshes.forEach(visit)},'paint',keep);
  return view=>sheetView(e,scene,view,1.4);
}
test('sheets inspect all materials but protect only the glass primitive, plus protected objects',()=>{
  const meshes=[plate(0,0,0,6),plate(0,2.5,.1,1,'side_glass_c'),plate(1,4,.2,1)];
  const original=structuredClone(meshes);
  const draw=setup(meshes,['plate1']);
  const a=draw(0),b=draw(1);
  const sample=(s,x)=>s.data[4*(s.w*150+Math.round(44+x*s.scale))];
  assert.equal(sample(a,1),PANEL);
  assert.equal(sample(a,3),KEEP);
  assert.equal(sample(a,4.5),KEEP);
  assert.equal(sample(b,3),PANEL);
  assert.deepEqual(meshes,original);
  for(const r of [...a.faces,...a.titles]){
    for(let y=r.y;y<r.y+r.h;y++){
      const row=a.data.subarray(4*(y*a.w+r.x),4*(y*a.w+r.x+r.w));
      assert.ok(!row.some((c,i)=>i%4===2&&c));
    }
  }
  assert.throws(()=>draw(3));
});
test('adjoining independent plates are not a continuous face region',()=>{
  const s=setup([plate(0,0,0,3),plate(1,3,0,3)])(0);
  assert.ok(s.faces.length>=2);
  assert.ok(s.faces.every(r=>r.x+r.w<1024||r.x>1024));
  assert.ok(s.titles.every(r=>r.w<980));
});
test('a fully protected surface does not receive a fallback design',()=>{
  const s=setup([plate(0,0,0,6)],['plate0'])(0);
  const plan=arrange(s,1,5);
  assert.ok(!plan.face&&!plan.title&&plan.notes.length);
  assert.throws(()=>faceAspect({width:3,height:2},[0,.1,.5,.1]));
  assert.equal(faceAspect({width:3,height:2},[0,0,.5,1]),.75);
});
test('shared barrel span is mirrored, restricted to the intersection and never guessed when missing',()=>{
  function gun(view,x,end){
    const w=240,h=70,data=new Uint8Array(w*h*4);
    for(let y=10;y<42;y++)for(let i=x;i<end;i++)data[(y*w+i)*4]=GUN;
    return {w,h,view,data,scale:110};
  }
  const views=[gun(1,20,90),gun(0,145,205),gun(4,130,220)];
  const bands=sharedBands(views);
  assert.deepEqual(bands.map(b=>[b.x,b.w]),[[35,55],[150,55],[150,55]]);
  views[2].data.fill(0);
  assert.ok(sharedBands(views).every(b=>!b));
});
test('choose a coherent triplet before the largest isolated side, keep text clear',()=>{
  const r=(x,w=100,h=90)=>({x,y:100,w,h});
  const sheet=(view,faces)=>({view,faces,w:1000,scale:120,titles:[{...r(420,160,34),y:250}]});
  const views=[sheet(1,[r(50,120,110),r(700)]),sheet(0,[r(200)]),sheet(4,[r(200)])];
  const a=planTriplet(views,1,5);
  assert.ok(a[0].face.x>=700);
  assert.ok(a.every(p=>p.title.y>p.face.y+p.face.h));
  assert.ok(planTriplet(views,1,5,1)[0].face.x<200);
  assert.throws(()=>planTriplet(views.slice(1),1,5));
  const rows=a.map(layout=>({layout,canvas:{width:1000},scale:120}));
  assert.deepEqual(crossCheck(rows),[]);
  rows[2].layout.face.x+=200;
  assert.ok(crossCheck(rows).length);
});
test('part roles honour explicit protection before wheel and tube heuristics',()=>{
  const role=(name,o)=>sheetRole({name,size:[4,.25,.25],center:[0,2,0],...o});
  assert.equal(role('track_l_1'),TRACK);
  assert.equal(role('wheel',{wheel:true}),WHEEL);
  assert.equal(role('wheel',{wheel:true,protected:true}),KEEP);
  assert.equal(role('gun_barrel_40'),GUN);
  assert.equal(role('bracket',{size:[.12,.08,.2]}),HARDWARE);
  assert.equal(role('aerial_1'),HARDWARE);
  assert.equal(role('rod',{barrel:true,center:[0,1,1.5]}),PANEL);
});
