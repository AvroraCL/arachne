import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import test from 'node:test';
import {decodeComponent,encodeComponent,workingColorCurve,writeDisplayRGB} from '../public/image-display-rgb.mjs';
import {bindMoveKernel} from '../public/image-move-kernel.mjs';
import {processRenderOutput,selectionBrushMask} from '../public/uv-selection-geometry.mjs';
import {boardGuides,guideSpace,guideLine,insertGuide} from '../public/image-guides.mjs';

test('ruler and move guides round-trip in board pixels and migrate once per workspace',()=>{
  const doc={width:320,height:180};
  const guides=boardGuides({}, {x:[.5,.5],y:[.5]});
  const rows=guides.list('one',doc);
  assert.deepEqual(rows.map(g=>[g.axis,g.pos]),[['v',160],['h',90]]);
  assert.equal(insertGuide(rows,'h',90),false);
  assert.equal(insertGuide(rows,'h',72),true);
  const restored=boardGuides(guides.serialize());
  assert.deepEqual(restored.snap('two',doc),{x:[],y:[]});
  const snap=restored.snap('one',doc);
  assert.deepEqual(snap.x,[.5]);
  assert.equal(snap.y[0],.5);
  assert.equal(guideSpace(doc).pixels(1,snap.y[1]),72);
  const m={width:320,height:180,p00:[180,0],p10:[180,320],p01:[0,0],rect:{width:180,height:320}};
  const line=guideLine(m,rows[2]);
  assert.equal(line.x,108);
  assert.equal(line.angle,Math.PI/2);
});

test('incremental Rust coverage reproduces full strokes through pressure, scatter, breaks and overlapping segments',async()=>{
  const wasm=await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance}=await WebAssembly.instantiate(wasm);
  const {brush}=bindMoveKernel(instance.exports);
  const tile={x:0,y:0,active:new Float32Array(512*512*4)};
  const state={layer:{opacity:1},space:'srgb'},transfer=workingColorCurve('srgb'),images=new Map();
  const points=[[60,70,.4],[182,112,.9],[100,78,.3],[92,137,.8],[200,81,.6],[206,83,.75]];
  const frame=new Uint8Array(512*512*4),expected=new Uint8Array(frame.length);
  function draw(target,{box:[x,y,width,height],pixels}){
    for(let i=0;i<height;i++)target.set(pixels.subarray(i*width*4,(i+1)*width*4),((i+y)*512+x)*4);
  }
  let previous;
  for(let count=1;count<=points.length;count++){
    const stroke={radius:7/4096,spacing:.17,flow:.43,hardness:.31,opacity:.75,color:'#ad3198',
      pressureMode:'both',tip:{angle:32,roundness:.7,scatter:.3,seed:981},breaks:count>3?[3]:[],
      stamps:points.slice(0,count).map(([x,y,p])=>[x/4096,y/4096,p])};
    const edits=[{target:'pixels',stroke}],progress={previous};
    const full=brush(tile,edits,state,images,transfer);
    const part=brush(tile,edits,state,images,transfer,false,false,progress);
    if(count===points.length)assert.ok(part.box[2]<full.box[2]/3);
    draw(frame,part);draw(expected,full);
    assert.deepEqual(frame,expected);
    previous=progress.next;
  }
});

test('a large brush replays the tile when the authored spacing budget changes',async()=>{
  const wasm=await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance}=await WebAssembly.instantiate(wasm);
  const {brush}=bindMoveKernel(instance.exports);
  const tile={x:0,y:0,active:new Float32Array(512*512*4)};
  const transfer=workingColorCurve('srgb'),state={layer:{opacity:1},space:'srgb'},images=new Map();
  const stroke={stamps:[[.01,.02],[.04,.02]],radius:400/4096,spacing:.05,flow:.5,hardness:.5,opacity:.8,color:'#654321'};
  const edit={target:'pixels',stroke},first={};
  brush(tile,[edit],state,images,transfer,false,true,first);
  stroke.stamps.push([.11,.02]);
  const progress={previous:first.next};
  const resumed=brush(tile,[edit],state,images,transfer,false,true,progress);
  assert.equal(progress.previous,null);
  assert.deepEqual(resumed,brush(tile,[edit],state,images,transfer,false,true));
});

test('Rust pen subdivision preserves the open and closed path vertices',async()=>{
  const wasm=await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance:{exports:{memory,__heap_base,flatten_pen_path_v1:flatten}}}=await WebAssembly.instantiate(wasm);
  const open={closed:false,anchors:[{point:[.22,.31],outgoing:[.43,-.15]},
    {point:[.82,.65],incoming:[-.52,.42]},{point:[.45,.66],incoming:[.4,-.45]}]};
  const closed={closed:true,anchors:Array.from({length:17},(_,i)=>({
    point:[(i*7%17)/16,(i*5%17)/16],incoming:[.5,-.7],outgoing:[1,-.4]
  }))};
  for(const [path,count,expected] of [
    [open,244,'542a44a6142f85a16df2392ffb7718ccee14a119902055cbcf65df891d92ffc4'],
    [closed,2471,'7aa5d615036b913db1b3f80fc23ceb0f6a1020fd3d560482ff0239c4d85b7251']
  ]){
    const input=Math.ceil(Number(__heap_base.value)/8)*8;
    const output=input+path.anchors.length*48;
    const pages=Math.ceil((output+count*16-memory.buffer.byteLength)/65536);
    if(pages>0)memory.grow(pages);
    new Float64Array(memory.buffer,input,path.anchors.length*6).set(
      path.anchors.flatMap(({point,incoming=[0,0],outgoing=[0,0]})=>[...point,...incoming,...outgoing]));
    const used=flatten(input,path.anchors.length,path.closed,output,count);
    assert.equal(used,count);
    const bytes=Buffer.from(memory.buffer,output,used*16);
    assert.equal(bytes.length,count*16);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),expected);
    const [x,y]=path.anchors[path.closed?0:path.anchors.length-1].point;
    assert.equal(bytes.readDoubleLE(bytes.length-16),x);
    assert.equal(bytes.readDoubleLE(bytes.length-8),y);
  }
});

function pixels(count,seed){
  const data=new Uint8ClampedArray(count*4);
  for(let i=0;i<data.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    data[i]=seed>>>24;
  }
  // Include clear, opaque and partly covered pixels in all three planes.
  for(let i=0;i<count;i++){
    if(i%7===0)data[4*i+3]=0;
    else if(i%11===0)data[4*i+3]=255;
  }
  return data;
}

test('Rust PNG strips preserve sample bytes, row order and render region alpha',async()=>{
  const wasm=await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance}=await WebAssembly.instantiate(wasm);
  const {pngStrip}=bindMoveKernel(instance.exports);
  const width=5,height=7;
  const high=pixels(width*height,184),lower=pixels(width*height,781);
  for(const low of [null,lower])for(const opaque of [false,true]){
    const bytesPerPixel=low?8:4,stride=1+width*bytesPerPixel;
    for(const [left,top,right,bottom] of [[0,0,width,height],[1,2,4,6],[-1,1,3,4]]){
      const compressed=new CompressionStream('deflate');
      const writer=compressed.writable.getWriter();
      const decodedStream=compressed.readable.pipeThrough(new DecompressionStream('deflate'));
      const result=new Response(decodedStream).arrayBuffer();
      const frame=[width,height];
      const plan=processRenderOutput({action:'pngStrips',frame,
        region:{frame,output:frame,crop:false,pixels:[Math.max(0,left),top,right,bottom]}});
      for(const {read,rows} of plan.strips){
        // WebGL reads just the intersection into a compact, bottom-up window.
        const count=read?.[2]??0;
        const strip=pngStrip(width,rows,!!low,plan.left,count,opaque);
        assert.equal(strip.high.length,count*rows*4);
        if(read)for(let row=0;row<rows;row++){
          const start=((read[1]+row)*width+read[0])*4,end=start+count*4;
          strip.high.set(high.subarray(start,end),row*count*4);
          if(low)strip.low.set(low.subarray(start,end),row*count*4);
        }
        await writer.write(strip.finish());
      }
      await writer.close();
      const bytes=Buffer.from(await result);
      assert.equal(bytes.length,height*stride);
      for(let y=0;y<height;y++){
        const row=bytes.subarray(y*stride,(y+1)*stride);
        assert.equal(row[0],1);
        const decoded=new Uint8Array(row.subarray(1));
        for(let i=bytesPerPixel;i<decoded.length;i++)decoded[i]+=decoded[i-bytesPerPixel];
        for(let x=0;x<width;x++){
          const i=((height-y-1)*width+x)*4;
          const visible=x>=left&&x<right&&y>=top&&y<bottom;
          const expected=visible?[...high.subarray(i,i+4)]:[0,0,0,opaque?255:0];
          const expectedLow=visible&&low?low.subarray(i,i+4):expected;
          const sample=low?expected.flatMap((byte,c)=>[byte,expectedLow[c]]):expected;
          assert.deepEqual([...decoded.subarray(x*bytesPerPixel,(x+1)*bytesPerPixel)],sample);
        }
      }
    }
  }
});

function curve(space){
  return {
    linear:Float32Array.from({length:256},(_,i)=>space==='linear'?i/255:decodeComponent(i/255,space)),
    byte:Uint8ClampedArray.from({length:65536},(_,i)=>255*(space==='linear'?i/65535:encodeComponent(i/65535,space))),
  };
}

test('Rust drag alpha bounds preserve faint edges across strips inside a strided plane',async()=>{
  const {instance}=await WebAssembly.instantiate(await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url)));
  const {paintedRegion}=bindMoveKernel(instance.exports);
  const stride=545,height=137,left=304,top=211;
  const data=new Uint8Array(stride*height*4);
  // Colored but transparent pixels do not make the strip visible.
  for(let i=0;i<data.length;i+=4)data[i]=255;
  for(const [x,y,alpha] of [[2,9,255],[6,9,1],[535,120,254],[540,122,255]])
    data[4*(y*stride+x)+3]=alpha;
  const region=[left+5,top+8,left+536,top+130];
  assert.deepEqual(paintedRegion(data,stride,left,top,region),[left+6,top+9,left+536,top+121]);
  assert.equal(paintedRegion(data,stride,left,top,region,true),true);
  const blank=[left+7,top+8,left+534,top+130];
  assert.equal(paintedRegion(data,stride,left,top,blank),null);
  assert.equal(paintedRegion(data,stride,left,top,blank,true),false);
});

test('Rust drag compositor keeps the original RGBA bytes across strip boundaries and clipping',async()=>{
  const {instance}=await WebAssembly.instantiate(await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url)));
  const {band:composite}=bindMoveKernel(instance.exports);
  const sprite={width:320,height:217,data:pixels(320*217,524)};
  const side=180;
  const band={window:[2070,1810,side],ink:pixels(side*side,915),underlay:pixels(side*side,390)};
  const cases=[
    // Hashes from the JavaScript compositor on the same planes.
    {width:277,height:141,left:1999,top:1775,space:'srgb',hash:'4c26b2038b9dae6ce2da9a85e7f189e07a9f46a10ab5b96d526660f8ac9c18c0'},
    {width:277,height:195,left:1999,top:1775,space:'linear',hash:'e6f762fd1de5fc4470a2519b0e47710119e7812049d68a00ce398aa852dd14e9'},
    {width:13,height:29,left:1999,top:1775,space:'srgb',hash:'77155df5bc349fdf200a1abf3c41b360df42f706b60c8d8bb2f761123049ebc0'},
  ];
  let memory;
  for(const {width,height,left,top,space,hash} of cases){
    const data=pixels(width*height,730);
    composite(sprite,{width,height,data},1982,1768,left,top,band,curve(space));
    assert.equal(createHash('sha256').update(data).digest('hex'),hash);
    memory??=instance.exports.memory.buffer.byteLength;
    assert.equal(instance.exports.memory.buffer.byteLength,memory,'scratch space does not grow with strip count');
  }
  const {width,height,left,top,space,hash}=cases[0];
  const rows=111,data=pixels(width*height,730);
  const rectangle={window:[2070,1810,side,rows],
    ink:band.ink.subarray(0,side*rows*4),underlay:band.underlay.subarray(0,side*rows*4)};
  composite(sprite,{width,height,data},1982,1768,left,top,rectangle,curve(space));
  assert.equal(createHash('sha256').update(data).digest('hex'),hash);
});

test('Rust drag compositor preserves layered foreground order, transparency and color transfer',async()=>{
  const {instance}=await WebAssembly.instantiate(await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url)));
  const {stack}=bindMoveKernel(instance.exports);
  const width=277,height=195,left=1999,top=1775,x=1982,y=1768;
  const sprite={width:320,height:217,data:pixels(320*217,524)};
  const plane=(blend,window,seed,withGround=false)=>{
    const [,,w,h=w]=window;
    return {blend,window,ink:pixels(w*h,seed),...(withGround&&{underlay:pixels(w*h,seed+7)})};
  };
  const multiply=plane('multiply',[2002,1742,260,131],641);
  const screen=plane('screen',[2142,1828,175,114],562);
  const normal=plane('normal',[2050,1811,148],985);
  const lowerOverlay=plane('overlay',[2014,1800,138,104],239,true);
  const upperOverlay=plane('overlay',[2120,1821,120,117],602,true);
  const packet=({ink,window:[x,y,width,height=width],blend})=>({bytes:ink,bounds:[x,y,x+width,y+height],stride:width,blend});
  const lower=plane('normal',[2110,1830,89,64],851);
  const ordered=[packet(lower),{bytes:sprite.data,bounds:[x,y,x+sprite.width,y+sprite.height],stride:sprite.width,blend:'normal'},
    packet(lowerOverlay),packet(multiply),packet(upperOverlay)];
  // SHA-256 from the previous JS loops, with identical sprites and patch origins.
  const cases=[
    [[],null,'ebe5b6c3aefc7cfe440f039c49f146a53dcca6978fd1203d06e2d6012d480f30','673eacfadf6faa2e673d37bff89bd646299cc020477502de151939d7d5bf13ac'],
    [[multiply],null,'f2c620e6b676a322c3f9a800545d3edbec02972b6e59ac7a5fc3fd55dc4de7af','135009982c066b57b78f56dd5734e0d136446b45c60b42d5819ac106801731a1'],
    [[normal,multiply,screen],null,'ffefa6dc04b09bb9159655675ff0b675a13f8f3d0b2e18b8fb5551d08607a6a2','30fed4eaf57b1ff5171c67cd65d574c5058fae6a90623fad394bc53dc02fe4cd'],
    [[lowerOverlay,multiply,upperOverlay],ordered,'f5ff73be01c783d52d632b7bcaa583f11a2bc20c60c6c5a471c04bbd313cbc12','4cac885626f8ae07aa6a3e4b2f85975d907195e59140236248b3a230242eb5b5']
  ];
  for(const [front,layers,srgb,linear] of cases)for(const [space,expected] of [['srgb',srgb],['linear',linear]]){
    const data=pixels(width*height,730);
    stack(sprite,{width,height,data},x,y,left,top,front,layers,curve(space));
    assert.equal(createHash('sha256').update(data).digest('hex'),expected);
  }
});

test('drag backdrop restores vacated rows and overlays prior movers before blending',async()=>{
  const {instance}=await WebAssembly.instantiate(await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url)));
  const {band,stack}=bindMoveKernel(instance.exports);
  const left=12,top=40,width=4,height=70;
  const sprite={width,height,data:pixels(width*height,524)};
  const backdrop={bytes:pixels(9*80,139),stride:9,origin:[10,35],planes:[
    {bounds:[13,45,16,103],clear:true},
    {bytes:pixels(11*75,524),stride:11,origin:[8,35],bounds:[12,69,15,108]},
    {bytes:pixels(4*49,612),stride:4,bounds:[14,60,18,109]}
  ]};
  const front={ink:pixels(3*55,781),underlay:pixels(3*55,812),window:[13,47,3,55],blend:'overlay'};
  const overlay=curve('srgb');
  const prepared=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const [px,py]=[left+x,top+y];
    let value=backdrop.bytes.subarray(4*((py-35)*9+px-10),4*((py-35)*9+px-10)+4);
    for(const plane of backdrop.planes){
      const [l,t,r,b]=plane.bounds;
      if(px<l||px>=r||py<t||py>=b)continue;
      if(plane.clear){value=[0,0,0,0];continue;}
      const [ox,oy]=plane.origin??plane.bounds,at=4*((py-oy)*plane.stride+px-ox);
      value=plane.bytes.subarray(at,at+4);
    }
    prepared.set(value,4*(y*width+x));
  }
  for(const compose of [
    (patch,input)=>stack(sprite,patch,left,top,left,top,[],null,overlay,input),
    (patch,input)=>band(sprite,patch,left,top,left,top,front,overlay,input)
  ]){
    const expected=prepared.slice(),actual=new Uint8ClampedArray(expected.length).fill(177);
    compose({data:expected,width,height});
    compose({data:actual,width,height},backdrop);
    assert.deepEqual(actual,expected);
  }
});

test('a floating composite requires complete opacity across every rendered strip',async()=>{
  const {instance}=await WebAssembly.instantiate(await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url)));
  const {stack}=bindMoveKernel(instance.exports);
  const width=2,height=130,data=new Uint8ClampedArray(width*height*4);
  const sprite={width,height,data};
  const backdrop={origin:[0,0],stride:width,bytes:new Uint8Array(data.length).fill(255),planes:[],checkOpaque:true};
  const patch={width,height,data:data.slice()};
  const compose=()=>stack(sprite,patch,0,0,0,0,[],null,curve('srgb'),backdrop);
  assert.equal(compose(),true);
  for(const row of [0,64,129]){
    const alpha=row*width*4+3;
    backdrop.bytes[alpha]=254;assert.equal(compose(),false);backdrop.bytes[alpha]=255;
  }
});

test('Rust brush image strips preserve source alpha, luminance rounding and selection masks',async()=>{
  const {instance}=await WebAssembly.instantiate(await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url)));
  const {decodeBrushImage}=bindMoveKernel(instance.exports);
  const opaque=pixels(32768*2+23,776);
  for(let i=3;i<opaque.length;i+=4)opaque[i]=255;
  opaque.set([0,0,250,255,0,0,0,255,255,255,255,255],32767*4);
  const transparent=opaque.slice();
  transparent[transparent.length-1]=17;
  const light=(rgba,at)=>.299*rgba[at]+.587*rgba[at+1]+.114*rgba[at+2];
  const reference=(rgba,mode)=>Float32Array.from({length:rgba.length/4},(_,i)=>{
    const at=i*4,alpha=rgba[at+3]/255,luma=Math.round(light(rgba,at))/255;
    return mode==='alpha'?alpha:mode==='opaque'?1-luma:1-(1-luma)*alpha;
  });
  const expected=reference(opaque,'opaque'),decoded=decodeBrushImage(opaque,true);
  assert.deepEqual(decoded,expected);
  assert.deepEqual(decodeBrushImage(transparent,true),reference(transparent,'alpha'));
  assert.deepEqual(decodeBrushImage(transparent,false),reference(transparent,'texture'));
  for(const [input,mode] of [[opaque,'opaque'],[transparent,'alpha']]){
    const packed=decodeBrushImage(input,true,true);
    assert.ok(packed instanceof Uint8Array);
    assert.equal(packed.byteLength,input.length/4);
    assert.deepEqual(Float32Array.from(packed,value=>value/255),reference(input,mode));
  }
  const selected=pixels(32768*3+39,303);
  const mask=new Uint8ClampedArray(selected.length);
  for(let i=0;i<mask.length;i+=4)mask[i+3]=Math.round(selected[i+3]*(1-light(selected,i)/255));
  assert.equal(selectionBrushMask(selected),true);
  assert.deepEqual(selected,mask);
  const white=Uint8ClampedArray.of(255,255,255,255,0,0,0,0);
  assert.equal(selectionBrushMask(white),false);
  assert.deepEqual(white,new Uint8ClampedArray(8));
  assert.deepEqual(decoded,expected,'subsequent calls do not overwrite decoded samples');
});

test('Rust brush tile decode keeps cropped working-space colors and hidden RGB exact',async()=>{
  const {instance}=await WebAssembly.instantiate(await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url)));
  const {decodeBrushTile}=bindMoveKernel(instance.exports);
  const stride=623,rows=149,rgba=pixels(stride*rows,1049);
  const tile=(x,y,width,height,transfer)=>{
    const reference=new Float32Array(width*height*4);
    for(let row=0;row<height;row++)for(let col=0;col<width;col++){
      const src=4*((y+row)*stride+x+col),dst=4*(row*width+col),a=rgba[src+3]/255;
      for(let channel=0;channel<3;channel++)reference[dst+channel]=transfer.linear[rgba[src+channel]]*a;
      reference[dst+3]=a;
    }
    const actual=decodeBrushTile(rgba,stride,x,y,width,height,transfer);
    assert.deepEqual(actual,reference);
    return {actual,reference};
  };
  const {actual,reference}=tile(stride-512,rows-85,512,85,curve('srgb'));
  const memory=instance.exports.memory.buffer.byteLength;
  tile(0,0,stride,19,curve('linear'));
  tile(53,13,512,128,curve('srgb'));
  assert.equal(instance.exports.memory.buffer.byteLength,memory,'strip arena does not grow with tile height');
  assert.deepEqual(actual,reference,'later tiles do not overwrite pixels already held by the brush');
});

test('Rust display conversion preserves ICC preview bytes, soft alpha and the gamut marker across strips',()=>{
  const source=pixels(32768*2+29,961);
  source.set([0,255,0,93,0,255,0,0],4*(32768-1));
  // Hashes from the original JavaScript ICC path, before initializing its optional accelerator.
  const cases=[
    ['display-p3',true,'display-p3','0437eb5a42e56200106b4ad6c7d081b903726d8b4ea73a386d4b439a7311b42a'],
    ['display-p3',true,'srgb','3c6ec0520db3ae94f41527eae9d3ddb20452286de469d61cad751b8a291b8847'],
    ['rec2020',false,'display-p3','13971229a2d62a611c94c13726eceab8c67ba9db478acdb514607182b83b40ae'],
    ['adobe-rgb',false,'srgb','94a05d1327ef756a239e6fd62c6e5550d8eb8722f6c152575d4a84a8fb1fd80d'],
    ['linear-srgb',false,'srgb','72f3d3912a0f57e6df430b57805a6c680132ddb01d8335c0909630e643dd632e'],
    ['prophoto-rgb',true,'display-p3','dd940b74b6eaa9816f5f7108e7fe02fe44ea9287c4bee37a3dba7c0e4941e338']
  ];
  for(const [space,warn,output,digest] of cases){
    const target=new Uint8ClampedArray(source.length);
    writeDisplayRGB(target,source,space,warn,output);
    assert.equal(createHash('sha256').update(target).digest('hex'),digest);
    const inPlace=source.slice();
    writeDisplayRGB(inPlace,inPlace,space,warn,output);
    assert.deepEqual(inPlace,target);
    if(space==='display-p3'&&output==='display-p3'){
      assert.deepEqual([...target.subarray(4*(32768-1),4*(32768+1))],[243,177,80,93,0,255,0,0]);
    }
  }
});

test('batched Rust brush input preserves smoothing, pressure, and disconnected subpaths',async()=>{
  const wasm=await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance}=await WebAssembly.instantiate(wasm);
  const {brushInput}=bindMoveKernel(instance.exports);
  const events=[[.25,.5,.09505],[.25,.5,.09505],[.2502,.5003,.1],
    [NaN,NaN,NaN],[.35,.6,NaN],[.3505,.602,NaN],[NaN,NaN,NaN]];
  const batch=brushInput(events,null,null,false,85,false);
  const [first,afterGap,tail]=batch.stamps;
  assert.deepEqual(first,[.25,.5,+(.09505).toFixed(4)]);
  assert.deepEqual(afterGap,[.35,.6]);
  assert.deepEqual(batch.breaks,[1]);
  assert.ok(tail[0]>.35&&tail[0]<.3505&&tail[1]>.6&&tail[1]<.602);
  assert.equal(batch.smooth,null);
  assert.equal(batch.lifted,true);
  const finish=brushInput([[.3505,.602,.55]],[.35,.6],tail,false,85,true);
  assert.deepEqual(finish.stamps,[[.3505,.602,.55]]);

  let last=null,smooth=null,lifted=false;
  const stamps=[],breaks=[];
  for(const event of events){
    const single=brushInput([event],smooth,last,lifted,85,false);
    if(single.breaks.length)breaks.push(stamps.length);
    stamps.push(...single.stamps);
    last=single.stamps.at(-1)??last;
    ({smooth,lifted}=single);
  }
  assert.deepEqual({stamps,breaks,smooth,lifted},batch);
});

test('Rust brush input rounds binary64 coordinates to the same decimal values',async()=>{
  const wasm=await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance}=await WebAssembly.instantiate(wasm);
  const {brushInput}=bindMoveKernel(instance.exports);
  const points=Array.from({length:1024},(_,index)=>
    [(index*887.0+.5)/1_000_000,(index*491.0+.5)/1_000_000,(index*7.0+.5)/10_000]);
  assert.deepEqual(brushInput(points,null,null,false,0,false).stamps,
    points.map(([x,y,p])=>[+x.toFixed(6),+y.toFixed(6),+p.toFixed(4)]));
});

test('Rust material brush samples interpolate pressure and preserve authored ray hits',async()=>{
  const wasm=await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance}=await WebAssembly.instantiate(wasm);
  const {materialBrushSegment,materialBrushStamp}=bindMoveKernel(instance.exports);
  assert.deepEqual([...materialBrushSegment([10,20,.25],[18,26,.625],4,false)],
    [10+8/3,22,.375,10+16/3,24,.5,18,26,.625]);
  assert.equal(materialBrushSegment([10,20,NaN],[11,20,NaN],3,true).length,0);
  assert.deepEqual([...materialBrushSegment([10,20,.42],[11,20,.43],3,true,true)],[11,20,.43]);
  assert.equal(materialBrushSegment([10,20,NaN],[10,20,NaN],3,true,true).length,0);
  assert.deepEqual([...materialBrushSegment([10,20,.2],[11,20,.4],3,true)],[11,20,.4]);
  assert.equal(materialBrushSegment([0,0,NaN],[5000,0,NaN],3,false).length,1024*3);

  const point=[-1.234565,-.100005,0],normal=[.001005,0,1];
  const first=materialBrushStamp(point,normal,null,.37005,1);
  assert.deepEqual(first,[...point,...normal].map(n=>+n.toFixed(5)).concat(+(0.37005).toFixed(4)));
  assert.equal(materialBrushStamp([point[0]+.02,point[1],0],normal,first,NaN,1),null);
  assert.equal(materialBrushStamp(point,normal,first,.38,1),null);
  assert.equal(materialBrushStamp(point,normal,first,.38,1,true),null);
  assert.equal(materialBrushStamp([point[0]+.02,point[1],0],normal,first,.38,1,true)[6],.38);
  assert.notEqual(materialBrushStamp(point,normal,first,.42,1),null);
  assert.deepEqual(materialBrushStamp([.12345678,.98765432],null,null,NaN,1),[.123457,.987654]);
});

test('Rust thinning preserves both ends and ordering of every long-stroke segment',async()=>{
  const wasm=await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance}=await WebAssembly.instantiate(wasm);
  const {thinBrushHistory}=bindMoveKernel(instance.exports);
  const source=Array.from({length:2048},(_,i)=>[i/2048,0]);
  const breaks=[8,11,1025,2047];
  const result=thinBrushHistory(source,breaks);
  const kept=result.stamps.map(p=>source.indexOf(p));
  assert.ok(kept.length<1500);
  assert.ok(kept.every((n,i)=>!i||n>kept[i-1]));
  assert.equal(kept[0],0);assert.equal(kept.at(-1),2047);
  for(let i=0;i<breaks.length;i++)
    assert.deepEqual(kept.slice(result.breaks[i]-1,result.breaks[i]+1),[breaks[i]-1,breaks[i]]);
});

test('long strokes retain early bends and pressure peaks across repeated compaction',async()=>{
  const wasm=await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance}=await WebAssembly.instantiate(wasm);
  const {thinBrushHistory}=bindMoveKernel(instance.exports);
  let stamps=[];
  for(let i=0;i<6144;i++){
    if(stamps.length>=2048)stamps=thinBrushHistory(stamps,[]).stamps;
    const wave=Math.sin(i*Math.PI/16);
    stamps.push([i/8192,i<1024?.5+wave*12/4096:.5,i<1024?.5:.5+wave*.4]);
  }
  for(const [start,axis,amplitude] of [[0,1,11/4096],[1024,2,.37]]){
    const values=stamps.filter(([u])=>u*8192>=start&&u*8192<start+256).map(p=>p[axis]);
    assert.ok(Math.max(...values)>.5+amplitude&&Math.min(...values)<.5-amplitude);
  }
});
