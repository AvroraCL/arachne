import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {inspectSurface} from '../public/wt-surface-check.mjs';
import {panelImage,inventory,render,similar,width,height} from '../public/wt-assist-core.mjs';
import {hardSteps,placement,maskSources,BLOCKED,FOLD,SEAM,MARGIN} from '../public/wt-audit.mjs';
import {scanVehicle} from '../public/wt-vehicle-scan.mjs';
import {inspectDDS} from '../public/wt-quality.mjs';
import {previewTransform,fitClearance} from '../public/wt-live-transform.mjs';
const wasm=await WebAssembly.compile(await readFile(new URL('../public/chromove-dds.wasm',import.meta.url)));

function quad(id,z,mirror=false){
  return {id,name:'part'+id,active:true,same:true,
    positions:[0,0,z,1,0,z,1,1,z,0,1,z],
    indices:new Uint32Array([0,1,2,0,2,3]),
    uv:mirror?[1,0,0,0,0,1,1,1]:[0,0,1,0,1,1,0,1]};
}
function setup(parts,protectedNames=[]){
  const e=new WebAssembly.Instance(wasm).exports;
  const scene=inventory(e,{targets:()=>[[128,64]],geometry:(_,fn)=>parts.forEach(fn)},'body',protectedNames);
  return {engine:e,scene,draw:params=>render(e,scene,{selected:[0],kind:0,axis:2,center:50,band:25,count:12,
    view:0,front:false,focus:false,shared:false,color:'#ffcaff',...params})};
}
test('rectangular WT UV and component selection keep hard edges, original indices and mirrored risk',()=>{
  const parts=[quad(0,-1),quad(1,1,true)],copy=structuredClone(parts);
  const {scene,draw}=setup(parts);
  assert.deepEqual(similar(scene.parts,scene.parts[0]).map(p=>p.id),[0,1]);
  const both={selected:[0,1],shared:true};
  const n=128*64;
  const a=draw();
  assert.equal(a.overlap,n);
  assert.equal(a.mirror,n);
  assert.equal(a.pixels,0);
  assert.equal(draw({shared:true}).pixels,0);
  assert.equal(draw(both).pixels,n);
  assert.equal(draw({...both,front:true}).pixels,0);
  assert.equal(draw({...both,kind:3,axis:0,center:0}).pixels,0);
  assert.equal(draw({...both,kind:3,axis:0}).pixels,n/4);
  const b=setup(parts,['part1']).draw(both);
  assert.equal(b.protectedPixels,n);assert.equal(b.pixels,0);
  assert.deepEqual(parts,copy);
});
test('other materials occlude the picked side but only same-source aliases block UV',()=>{
  const other={...quad(1,1),active:false,same:false,uv:null};
  const {draw}=setup([quad(0,-1),other]);
  const hit=width*height/2+width/2;
  assert.equal(draw({front:true}).objects[hit],2);
  assert.equal(draw({front:true}).pixels,0);
  assert.equal(draw({front:true,view:1}).objects[hit],1);
  assert.equal(draw({front:true,view:1}).pixels,8192);
  assert.equal(draw().pixels,8192);
  const alias=setup([quad(0,-1),{...quad(1,1),active:false}]);
  assert.equal(alias.draw({shared:true}).pixels,0);
});
test('wheel rings, ticks, axial bands and invalid input',()=>{
  const {draw}=setup([quad(0,1)]);
  const ring=draw({kind:1}),ticks=draw({kind:2});
  assert.ok(ticks.pixels>0&&ticks.pixels<ring.pixels&&ring.pixels<8192);
  assert.equal(draw({kind:3,axis:0,center:0}).pixels,1024);
  assert.throws(()=>draw({count:0}));
  assert.throws(()=>draw({selected:[]}));
  assert.throws(()=>setup([{...quad(0,1),indices:[0,1,9]}]));
  assert.throws(()=>setup([{...quad(0,1),uv:[NaN,1]}]));
});

const point=width*height/2+width/2-100;

// Separate render corners, including across primitives of the same object.
// The central fitting is in front of the plate but shares its object id.
function fitting(length=.06,breadth=.06,depth=.01,n=8){
  const positions=[],uv=[],indices=[];
  for(let i=0;i<n;i++)for(const k of [-1,i,(i+1)%n]){
    const x=k<0?0:Math.cos(k*2*Math.PI/n),y=k<0?0:Math.sin(k*2*Math.PI/n);
    indices.push(indices.length);
    positions.push(.5+x*length/2,.5+y*breadth/2,.02+(k<0?depth:0));
    uv.push(.75+x*.2,.5+y*.4);
  }
  return {...quad(0,0),positions,uv,indices:new Uint32Array(indices)};
}
const plateBase=()=>({...quad(0,0),uv:[0,0,.5,0,.5,1,0,1]});
const middle=width*height/2+width/2;
// Same square cap, opposite diagonals, wrapped UVs and separate positions
// within one object. Its side walls collapse to lines in this test atlas.
function cap(x,flip=false,u=.625){
  const positions=[],uv=[],indices=flip?[3,2,1,3,1,0]:[0,1,2,2,3,0];
  for(const z of [.04,.02])for(const [a,b] of [[0,0],[1,0],[1,1],[0,1]]){
    positions.push(x+a*.06,.45+b*.06,z);
    uv.push(u+a*.125,.25+b*.25);
  }
  for(let i=0;i<4;i++){
    const j=(i+1)%4;
    indices.push(i,j,j+4,i,j+4,i+4);
  }
  return {...quad(0,0),positions,uv,indices:new Uint32Array(indices)};
}
test('flat fill toggles exactly one exclusive set of repeated fasteners without enabling global reuse',()=>{
  const parts=[plateBase(),cap(.1),cap(.3,true,1.625),cap(.5,false,.8),cap(.7,true,.8)];
  const original=structuredClone(parts),{draw}=setup(parts);
  const base=draw({hardware:3});
  assert.deepEqual(base.fittingGroups.groups,[
    {part:0,texels:256,members:[2,3]},{part:0,texels:256,members:[4,5]}]);
  assert.equal(base.pixels,4096);
  const fill=draw({hardware:1,allow:[3]});
  assert.equal(fill.pixels,4096+256);
  assert.equal(fill.overlap,512);
  assert.equal(fill.coverage[17*128+81],255);
  assert.equal(fill.coverage[17*128+103],0);
  assert.equal(draw({hardware:3,allow:[2,4]}).pixels,4096+512);
  assert.equal(draw({hardware:3}).pixels,4096);
  assert.equal(draw({hardware:3,allow:[3],front:true}).coverage[17*128+81],0);
  assert.equal(draw({hardware:3,allow:[2],kind:4}).mask[17*128+81]&32,32);
  assert.equal(draw({hardware:3,kind:3,band:100,allow:[2,3]}).coverage[17*128+81],0);
  assert.equal(draw({hardware:0}).pixels,4096);
  assert.deepEqual(parts,original);
});
test('even one outside claim vetoes the entire group, including aliases and unselected objects',()=>{
  const pair=[cap(.1),cap(.3,true)];
  for(const third of [cap(.5,false,.625+15/128),{...cap(.5),id:1,name:'other'},
    {...cap(.5),id:1,name:'alias',active:false},quad(0,0)]){
    const {draw}=setup([...pair,third]);
    const result=draw({hardware:3,allow:[1]});
    assert.deepEqual(result.fittingGroups.groups,[]);
    assert.ok(result.fittingGroups.conflicts.includes(1));
    assert.equal(result.coverage[17*128+81],0);
  }
  const unrelated={...cap(.5),id:1,name:'other',active:false,same:false};
  assert.equal(setup([...pair,unrelated]).draw({hardware:3,allow:[1]}).pixels,256);
  const locked=setup(pair,['part0']).draw({hardware:3,allow:[1,2],shared:true});
  assert.deepEqual(locked.fittingGroups.groups,[]);
  assert.equal(locked.pixels,0);
});
test('equal UV bounds with different interior coverage do not count as copies',()=>{
  const dented=cap(.3,true);
  dented.uv[4]=dented.uv[12]=.6875;
  const {draw}=setup([cap(.1),dented]);
  const result=draw({hardware:3});
  assert.deepEqual(result.fittingGroups.groups,[]);
  assert.deepEqual(result.fittingGroups.conflicts,[1,2]);
});
test('WT automatic protection groups split corners, preserves the plate and supports one temporary exception',()=>{
  const head=fitting(),split=(start,end)=>({...head,indices:head.indices.slice(start,end)});
  const {draw,engine}=setup([plateBase(),split(0,12),split(12)]);
  const base=draw({}).pixels;
  const all=draw({shared:true}).pixels;
  assert.ok(base>4096);
  const protectedView=draw({hardware:3});
  assert.deepEqual(protectedView.fittings,{fasteners:1,catches:0});
  assert.equal(protectedView.pixels,4096);
  // Even texels already vetoed on coincident edges are protected.
  assert.equal(protectedView.protectedPixels,all-4096);
  const id=protectedView.fittingIds[middle];
  assert.ok(id);assert.equal(protectedView.fittingIds[point],0);
  assert.equal(draw({hardware:3,allow:[id]}).pixels,base);
  assert.equal(draw({hardware:1}).pixels,4096);
  assert.equal(draw({hardware:0}).pixels,base);
  assert.throws(()=>draw({hardware:3,allow:[-1]}),/选择已失效/);
  assert.throws(()=>draw({hardware:2}),/保护模式/);
  inventory(engine,{targets:()=>[[128,64]],geometry:(_,fn)=>fn(quad(0,0))},'other');
  assert.throws(()=>draw({hardware:3,allow:[id]}),/纹理集已切换/);
});
test('WT hardware stops a multi-panel pick on a bolt and remains an occluder above the plate',()=>{
  const {draw,engine}=setup([plateBase(),fitting()]);
  const args={hardware:3,kind:4};
  const overview=draw(args);
  assert.ok(overview.audit.clear);
  assert.throws(()=>draw({...args,point:middle}),/受保护的小件/);
  assert.throws(()=>draw({...args,point:[point,middle]}),/受保护的小件/);
  const art=new Uint8Array(16).fill(255);
  panelImage(engine,2,2,art);
  const result=draw({...args,point,photo:true});
  assert.ok(result.audit.hidden>0);
  assert.equal(result.fittingIds,null);
  assert.ok(result.atlas[4*(32*128+30)+3]>0);
  assert.equal(result.atlas[4*(32*128+96)+3],0);
  assert.ok(draw({...args,point:middle,allow:[overview.fittingIds[middle]]}).pixels>0);
  assert.throws(()=>draw({...args,point:middle}),/受保护的小件/);
});
test('WT protection vetoes shared copies even with consistent reuse, preserves original rules and leaves audits alone',()=>{
  const pair=[fitting(),{...fitting(),id:1,name:'copy'}],all={selected:[0,1],shared:true};
  const {draw}=setup(pair);
  const base=draw(all).pixels;
  assert.ok(base);
  assert.equal(draw({...all,hardware:3,allow:[1]}).pixels,0);
  assert.equal(draw({...all,hardware:3,allow:[1,2]}).pixels,base);
  const kept=setup(pair,['copy']).draw({...all,hardware:3,allow:[1,2]});
  assert.equal(kept.pixels,0);
  const probe=draw({...all,kind:4,probe:true,hardware:3});
  assert.deepEqual(probe.risk,draw({...all,kind:4,probe:true}).risk);
  assert.equal(draw({...all,kind:5,hardware:3,existing:new Uint8Array(8192)}).fittings,null);
});
test('WT hardware modes distinguish thin caps, wide catches and structural graphics',()=>{
  const cap=setup([fitting(.098,.098,.004,32)]);
  assert.equal(cap.draw({hardware:1}).pixels,0);
  for(const t of [fitting(.14,.07,.013),fitting(.195,.116,.037,32)]){
    const {draw}=setup([t]);
    assert.ok(draw({hardware:1}).pixels>0);
    assert.equal(draw({hardware:3}).pixels,0);
  }
  const {draw}=setup([fitting(.223,.215,.074)]);
  assert.equal(draw({hardware:3}).pixels,draw({}).pixels);
});

function hinge(){
  // Two UV islands, opposite order in the atlas. A 30° fold with duplicate seam vertices.
  return {...quad(0,0),positions:[0,0,0, 1,0,0, 1,1,0, 0,1,0,
    1,0,0, 1.8660254,0,.5, 1.8660254,1,.5, 1,1,0],
    uv:[.5,0,1,0,1,1,.5,1, 0,0,.5,0,.5,1,0,1],
    indices:new Uint32Array([0,1,2,0,2,3,4,5,6,4,6,7])};
}
test('panel follows metric length across split UVs and stops at hard edges and gaps',()=>{
  const part=hinge(),original=structuredClone(part),{draw,engine}=setup([part]);
  const plate={kind:4,point};
  assert.equal(draw({kind:4}).pixels,0);
  const single=draw({...plate,angle:29});
  assert.equal(single.pixels,4096);
  assert.ok(single.audit.ink>290000,'picked panel should fill most of the preview height');
  assert.equal(draw({...plate,angle:31}).pixels,8192);
  assert.equal(draw({...plate,angle:31,point:point+200}).pixels,8192);
  const gradient=new Uint8Array(128*64*4);
  for(let i=0;i<128*64;i++)gradient.set([i%128*2,0,0,255],i*4);
  panelImage(engine,128,64,gradient);
  const {atlas}=draw({...plate,photo:true});
  const red=x=>atlas[(32*128+x)*4];
  // A 2:1 pattern should cover two equally wide panels, regardless of slope.
  assert.ok(Math.abs(red(127)-red(0))<=3);
  assert.ok(Math.abs(red(32)-red(96)-128)<=2);
  assert.deepEqual(part,original);
  part.positions[12]+=.001;part.positions[21]+=.001;
  assert.equal(setup([part]).draw(plate).pixels,4096);
  assert.throws(()=>draw({...plate,point:0}));
});
test('chart avoids shared UVs, protected parts, and handles straight-alpha art',()=>{
  const plate={kind:4,point,shared:true};
  assert.equal(setup([quad(0,0),quad(1,1)]).draw(plate).pixels,0);
  assert.equal(setup([quad(0,0)],['part0']).draw(plate).pixels,0);
  const {draw,engine}=setup([quad(0,0)]);
  assert.throws(()=>draw({...plate,photo:true}));
  panelImage(engine,2,1,new Uint8Array([255,0,0,255,0,255,0,0]));
  const {atlas,coverage}=draw({...plate,photo:true});
  const i=coverage.findIndex(a=>a>0&&a<255);
  assert.ok(i>=0);
  assert.deepEqual([...atlas.slice(i*4,i*4+4)],[255,0,0,coverage[i]]);
});
test('weak-axis sampling stays in physical units and guards the whole stamp, including hidden strokes',()=>{
  const {draw,engine}=setup([quad(0,0)]);
  const probe={kind:4,probe:true};
  assert.equal(draw(probe).density[point],64);
  assert.equal(draw({...probe,crop:[width/2,height/2,3]}).density[point],64);
  const heat=draw({kind:4,overlay:4,lineMm:20}).audit.density;
  assert.ok(heat.visible>0&&heat.low===heat.visible);
  assert.equal(draw({kind:4,overlay:4,lineMm:50}).audit.density.low,0);
  panelImage(engine,8,8,new Uint8Array(256).fill(255));
  const stamp={kind:4,guard:true,point,photo:true,lineMm:40,zoom:250};
  assert.ok(draw(stamp).pixels>0);
  assert.equal(draw({...stamp,lineMm:20}).pixels,0);
  assert.equal(draw({...stamp,lineMm:20,guard:false}).pixels,draw(stamp).pixels);
  const latch={...quad(1,.05),active:false,same:false,uv:null};
  latch.positions=latch.positions.map((v,k)=>k%3===0?.48+.04*v:v);
  const board=setup([quad(0,0),latch]);
  panelImage(board.engine,8,8,new Uint8Array(256).fill(255));
  const blocked=board.draw({...stamp,front:true});
  assert.equal(blocked.pixels,0);
  assert.ok(blocked.audit.rejected>0);
  assert.ok(board.draw({...stamp,offsetX:70}).pixels>0);
});
test('DDS inspection reads RGB even at zero alpha, rejects wrong extents and detects native colour edges',()=>{
  const {engine,draw}=setup([quad(0,0)]);
  const bytes=new Uint8Array(128+128*64*4),v=new DataView(bytes.buffer);
  for(const [at,n] of [[0,0x20534444],[4,124],[12,64],[16,128],[20,512],[76,32],[80,65],[88,32],[92,0xff0000],[96,65280],[100,255],[104,0xff000000]])v.setUint32(at,n,true);
  const read=()=>inspectDDS(engine,[128,64],bytes);
  assert.throws(()=>inspectDDS(engine,[128,64],bytes,'body_n.dds'),/颜色 DDS/);
  assert.throws(()=>inspectDDS(engine,[64,128],bytes),/尺寸/);
  assert.throws(()=>inspectDDS(engine,[128,64],bytes.subarray(0,150)));
  const paint=fn=>{
    for(let y=0;y<64;y++)for(let x=0;x<128;x++){
      const i=128+4*(y*128+x);
      bytes.fill(fn(x,y),i,i+3);
    }
    return read();
  };
  assert.ok(!paint(x=>x<60?0:255).marks.some(Boolean));
  const dds=paint((x,y)=>x<y+15?0:255);
  assert.ok(dds.marks.some(v=>v&1));
  const review=draw({kind:6,dds});
  assert.equal(review.pixels,0);
  assert.ok(review.counts[0]>0);
  const plain=draw({kind:6,dds,marked:false});
  assert.deepEqual(plain.counts,review.counts);
  assert.notDeepEqual(plain.rgba,review.rgba);
  assert.notEqual(plain.objects.buffer,engine.memory.buffer);
  assert.ok(paint(x=>[0,10,35,77,136,180,210,220][Math.max(0,Math.min(7,x-48))]).marks.some(v=>v&2));
  assert.ok(paint((x,y)=>x<64?0:100+y*2).marks.some(v=>v&4));
  v.setUint32(80,4,true);v.setUint32(84,0x35545844,true);
  bytes.fill(0,128);bytes[137]=0xf8;
  assert.deepEqual([...read().rgba.slice(0,3)],[255,0,0]);
});
test('antialiasing keeps partial coverage and is optional for hard-edged bands',()=>{
  const {draw}=setup([quad(0,0)]);
  const band={kind:3,axis:0,band:13};
  const partial=a=>a>0&&a<255;
  assert.ok(draw(band).coverage.some(partial));
  assert.ok(!draw({...band,aa:false}).coverage.some(partial));
});
test('check original masks without writing, including occluders in the same mesh',()=>{
  const part=hinge();
  part.positions.splice(12,12,.5,0,.1,1,0,.1,1,1,.1,.5,1,.1);
  const {draw}=setup([part]);
  const existing=new Uint8Array(8192).fill(255,4096);
  const exam={kind:5,point:width*height/2+width/2-200,existing};
  const {audit,pixels}=draw(exam);
  assert.equal(pixels,0);
  assert.deepEqual(audit.panel,{eligible:4096,covered:2048});
  assert.ok(Math.abs(audit.hidden/audit.ink-.5)<.01);
  assert.throws(()=>draw({...exam,existing:new Uint8Array(4096)}));
  assert.equal(draw({...exam,kind:4,front:true}).pixels,2048);
});
test('inspection distinguishes small holes from relief and highlights isolated fragments and long cuts',()=>{
  const w=100,h=80,n=w*h,ids=new Uint32Array(n).fill(1),depth=new Float32Array(n);
  const alpha=new Uint8Array(n),rgba=new Uint8Array(n*4);
  for(let y=10;y<60;y++)alpha.fill(255,y*w+20,y*w+80);
  for(let y=30;y<34;y++){
    alpha.fill(0,y*w+40,y*w+44);
    alpha.fill(255,y*w+5,y*w+9);
  }
  const run=()=>inspectSurface(w,h,ids,depth,new Uint8Array(n),alpha,rgba,2);
  assert.deepEqual(run(),{ink:3000,hidden:0,holes:1,islands:1,cuts:4,structural:0});
  depth[30*w+40]=.05;
  assert.equal(run().holes,0);assert.equal(run().structural,1);
});

test('registration across two stepped plates uses one projector, masks protect and preview follows bake',()=>{
  const parts=[quad(0,0),quad(1,.15)];
  parts.forEach((part,j)=>{
    part.positions=part.positions.map((v,k)=>k%3?v:v+j);
    part.uv=part.uv.map((v,k)=>k%2?v:(v+j)/2);
  });
  const {draw,engine}=setup(parts);
  const pattern=new Uint8Array(128*64*4);
  for(let i=0;i<128*64;i++)pattern.set([i%128*2,Math.floor(i/128)*4,128,255],i*4);
  panelImage(engine,128,64,pattern);
  const args={kind:4,point:[point,point+200],selected:[0,1],photo:true};
  const p=draw(args);
  assert.equal(p.pixels,8192);
  assert.ok(Math.abs(p.atlas[63*4]-p.atlas[64*4])<=3);
  assert.ok(Math.abs(p.atlas[96*4]-p.atlas[32*4]-128)<2);
  const mid=width*height/2+width/2;
  const check={rotation:30,zoom:80,offsetX:12,offsetY:-5};
  const live=p.rgba.slice();
  previewTransform({...p.drag,art:{width:128,height:64,data:pattern}},live,check);
  const baked=draw({...args,...check});
  for(let i=mid-170;i<mid+170;i+=30)for(let j=0;j<3;j++)
    assert.ok(Math.abs(live[4*i+j]-baked.rgba[4*i+j])<9);
  assert.throws(()=>draw({...args,point:[point,point+10]}));
  assert.equal(setup(parts,['part1']).draw({...args,photo:false}).pixels,4096);
});

test('marked eyes and mouth stay together across stepped and merged panel projections',()=>{
  for(const merged of [true,false]){
    const parts=[quad(0,0),quad(merged?0:1,merged?0:.15)];
    parts.forEach((part,j)=>{
      part.positions=part.positions.map((v,k)=>k%3?v:v+j*1.0002);
      part.uv=part.uv.map((v,k)=>k%2?v:(v+j)/2);
    });
    const {draw,engine}=setup(parts);
    panelImage(engine,128,64,new Uint8Array(128*64*4).fill(255));
    const subject=[.42,.3,.58,.64];
    const args={kind:4,photo:true,selected:merged?[0]:[0,1],point:[point,point+200],subject};
    const cross=draw(args);
    assert.equal(cross.pixels,0);
    assert.ok(cross.audit.subject.unsafe>0);
    assert.equal(cross.audit.areas.length,2);
    for(const rect of cross.audit.areas){
      const fit=fitClearance({...cross.drag,aspect:2},rect,0,subject,100);
      assert.equal(fit.zoom,100);
      const moved=draw({...args,...fit});
      assert.equal(moved.audit.subject.reason,'');
      assert.ok(moved.pixels>4096); // Artwork still extends across the seam.
      assert.ok(moved.audit.danger>0);
    }
    assert.equal(draw({...args,subject:null}).pixels,8192);
    assert.throws(()=>draw({...args,subject:[.5,.5,.5,1]}),/框选/);
  }
});
test('subject placement checks crops, UV aliases, transparent marks, rotation and front occlusion',()=>{
  const post={...quad(1,.04),active:false,same:false,uv:null};
  post.positions=post.positions.map((v,k)=>k%3===0?.44+.08*v:k%3===1?.25+.5*v:v);
  const {draw,engine}=setup([quad(0,0),post]);
  const image=new Uint8Array(256*128*4).fill(255);
  panelImage(engine,256,128,image);
  const subject=[.35,.38,.6,.62],args={kind:4,point,photo:true,subject};
  assert.equal(draw({...args,offsetX:200}).pixels,0);
  for(const rotation of [0,30,90]){
    const before=draw({...args,rotation});
    assert.ok(before.audit.subject.unsafe>0);
    assert.equal(before.pixels,0);
    const fit=fitClearance({...before.drag,aspect:2},before.audit.clear,rotation,subject);
    assert.ok(fit.zoom>=100);
    const moved=draw({...args,rotation,...fit});
    assert.equal(moved.audit.subject.reason,'');
    assert.ok(moved.pixels>0);
  }
  const duplicate=setup([quad(0,0),{...quad(1,-1),active:false}]);
  panelImage(duplicate.engine,256,128,image);
  assert.equal(duplicate.draw(args).audit.areas.length,0);
  const plain=setup([quad(0,0)]);
  panelImage(plain.engine,256,128,image);
  assert.equal(plain.draw({...args,offsetX:45}).pixels,0);
  for(let y=40;y<90;y++)image.fill(0,y*256*4+75*4,y*256*4+170*4);
  panelImage(plain.engine,256,128,image);
  const blank=plain.draw(args);
  assert.equal(blank.pixels,0);
  assert.match(blank.audit.subject.reason,/可见图案/);
});

test('WASM distinguishes folded seams, clear panels and occluders, including while dragging',()=>{
  const mid=width*height/2+width/2;
  const {draw}=setup([quad(0,0)]);
  assert.equal(draw({kind:4,probe:true}).risk[mid],0);
  const r=draw({kind:4,point,overlay:3});
  assert.ok(r.audit.danger>0&&r.audit.danger<r.audit.ink/4);
  const fold=setup([hinge()]).draw({kind:4,probe:true});
  assert.ok(fold.risk.some(v=>(v&FOLD)&&(v&SEAM)));
  const post={...quad(1,.04),active:false,same:false,uv:null};
  post.positions=post.positions.map((v,k)=>k%3===0?.44+.08*v:k%3===1?.25+.5*v:v);
  const board=setup([quad(0,0),post]);
  const probe=board.draw({kind:4,probe:true});
  assert.ok(probe.risk[mid]&BLOCKED);
  assert.ok(probe.risk.some(v=>v===MARGIN));
  assert.ok(probe.occlusionDepth[mid]-probe.depth[mid]>.039);
  const {x,y,w,h}=board.draw({kind:4}).audit.clear;
  for(let j=y;j<y+h;j++)assert.ok(!probe.risk.subarray(j*width+x,j*width+x+w).some(Boolean));
  const seed=(y+Math.floor(h/2))*width+x+Math.floor(w/2);
  const data=new Uint8Array(16).fill(255);
  panelImage(board.engine,2,2,data);
  const pic=board.draw({kind:4,point:seed,photo:true,overlay:1});
  assert.ok(pic.pixels>0&&pic.audit.danger>0&&pic.audit.hidden>0);
  const live=previewTransform({...pic.drag,art:{width:2,height:2,data}},pic.rgba.slice(),
    {rotation:0,zoom:100,offsetX:0,offsetY:0});
  assert.ok(live.blocked>0&&live.danger>=live.blocked);
  for(const rotation of [0,35,90]){
    const fit=fitClearance({...pic.drag,art:{width:2,height:2}},pic.audit.clear,rotation);
    assert.ok(fit);
    const baked=board.draw({kind:4,point:seed,photo:true,rotation,...fit});
    assert.ok(baked.audit.ink>1000);
    assert.equal(baked.audit.hidden,0);
    assert.equal(baked.audit.danger,0);
  }
  assert.equal(fitClearance(pic.drag,null,0),null);
  assert.throws(()=>board.draw({kind:4,probe:true,crop:[0,0]}),/预检参数/);
  const wide={width:16,height:2};
  panelImage(board.engine,wide.width,wide.height,new Uint8Array(128).fill(255));
  const strip=board.draw({kind:4,point:seed,photo:true});
  const fit=fitClearance({...strip.drag,art:wide},strip.audit.clear,0);
  assert.ok(fit.zoom>800);
  const moved=board.draw({kind:4,point:seed,photo:true,...fit});
  assert.ok(moved.audit.ink>0);
  assert.equal(moved.audit.hidden,0);
});

test('clipped stripes across hardware are distinct from intentional negative space',()=>{
  const w=64,h=10,n=w*h,ids=new Uint32Array(n).fill(1),depth=new Float32Array(n);
  const risk=new Uint8Array(n),behind=new Uint8Array(n),occlusionDepth=depth.slice();
  const alpha=Uint8Array.from(ids,(_,i)=>i%w>=2&&i%w<10||i%w>=29&&i%w<37?255:0);
  const check=()=>placement(w,h,{ids,depth,scale:200,behind,risk,occlusionDepth},alpha);
  assert.equal(check().interruptedLines,0);
  for(let y=0;y<h;y++)occlusionDepth.fill(.04,y*w+14,y*w+26);
  assert.equal(check().interruptedLines,10);
  assert.equal(check().peakMm,40);
  for(let y=0;y<h;y++)ids.fill(2,y*w+29,y*w+37);
  assert.equal(check().interruptedLines,0);
});

test('mask scan sees repeated hard stairs but not a smoothed edge or straight cutoff',()=>{
  const w=32,n=w*w;
  const steps=soft=>hardSteps(Uint8Array.from({length:n},(_,i)=>{
    const x=i%w-Math.floor(i/w);
    return soft&&!x?128:x>=0?255:0;
  }),w,w).some(Boolean);
  assert.ok(steps(false));assert.equal(steps(true),false);
  assert.ok(!hardSteps(new Uint8Array(n).fill(255,n/2),w,w).some(Boolean));
});

test('vehicle scan walks active and secondary stacks, reports skipped transforms, inspects six views and details',async()=>{
  const layer={mask:'abc',maskEnabled:true,x:.5,y:.5,scale:1,name:'test'};
  const jobs=maskSources({source:{material:'body'},paint:{assets:{abc:{width:128,height:64}},
    layers:[layer,{...layer,visible:false}],textureSets:{gun:{layers:[{...layer,scale:.5}]}}}});
  const parts=[quad(0,0),quad(1,.1)];
  parts[0].uv=parts[0].uv.map((v,k)=>k%2?v:v/2);
  parts[1].uv=parts[1].uv.map((v,k)=>k%2?v:.5+v/2);
  const regions={targets:()=>[[128,64]],geometry:(_,fn)=>parts.forEach(fn)};
  const {engine}=setup(parts);
  const rows=[],gray=Uint8Array.from({length:8192},(_,i)=>i%128<64?255:0);
  const scan=detail=>scanVehicle(engine,regions,jobs,async()=>gray,r=>rows.push(r),detail);
  await scan();
  assert.equal(rows.length,2);assert.ok(rows[0].skip);
  assert.equal(rows[1].results.length,6);
  assert.equal(rows[1].results[0].hidden,rows[1].results[0].ink);
  assert.ok(rows[1].results[0].hidden>0);
  await scan({slot:'body',index:0,view:0});
  assert.equal(rows[2].rgba.length,width*height*4);
  assert.deepEqual(rows[2].results[0],rows[1].results[0]);
});

test('detail audit refits geometry and keeps unmarked RGB separate from warnings',async()=>{
  const {engine}=setup([quad(0,0)]);
  const regions={targets:()=>[[128,64]],geometry:(_,fn)=>fn(quad(0,0))};
  const gray=new Uint8Array(8192);
  for(let y=17;y<24;y++)gray.fill(255,y*128+29,y*128+45);
  const source=new Uint8Array(8192*4);
  for(let i=0;i<8192;i++)source.set([127,69,83,255],4*i);
  const jobs=[{slot:'armour',layers:[{name:'art',color:'rgb',asset:'mask'}]}];
  const run=async (focus,crop)=>{
    let saved;
    await scanVehicle(engine,regions,jobs,async l=>l.channel===-1?source:gray,r=>{saved=r;},
      {slot:'armour',index:0,view:0,focus,crop});
    return saved;
  };
  const wide=await run(false),close=await run(true);
  assert.ok(close.zoom>5);
  const manual=await run(false,close.crop);
  assert.deepEqual(manual.results,close.results);
  assert.deepEqual(manual.rgba,close.rgba);
  assert.ok(close.results[0].ink>wide.results[0].ink*25);
  const i=(width*height/2+width/2)*4;
  assert.deepEqual([...close.original.slice(i,i+4)],[127,69,83,255]);
  assert.notDeepEqual(close.original,close.rgba);
});
