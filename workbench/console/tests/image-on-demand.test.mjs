import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {paintToolsExecutable} from '../paint-tools.mjs';

const base={kind:'image',visible:true,maskEnabled:false,opacity:1,x:.5,y:.5,scale:1,rotation:0,stretch:[1,1]};
const documentWith=layers=>({width:64,height:64,colorSpace:'srgb',layers});
const embedded={...base,id:'linked',embedded:{documentId:'child',width:64,height:64}};
const paper={...base,id:'sheet',kind:'shape',shape:{kind:'rectangle',width:64,height:64,
  strokeWidth:0,cornerRadius:0,fill:'#af2c63'}};
const preview=(config,command='image-preview')=>execFileSync(paintToolsExecutable(),[command],
  {input:JSON.stringify(config),stdio:'pipe',maxBuffer:4*1024*1024});

test('drawing resolves embedded content only for participating layers, keeping graph validation',()=>{
  // The unassigned image gives a deterministic error if the child is actually evaluated.
  const cfg={assets:{},imageDocumentId:'main',liveResolution:256,
    paint:{imageDocuments:{main:documentWith([paper]),child:documentWith([{...base,id:'missing',asset:'absent'}])}}};
  const doc=cfg.paint.imageDocuments.main;
  const expected=preview(cfg);
  const png=preview({...cfg,pngDepth:16},'image-export');
  const hidden={...base,id:'off',visible:false};
  for(const stack of [[{...embedded,opacity:0}],[{...embedded,visible:false}],
    [{...hidden,kind:'group'},{...embedded,parentId:'off'}],[hidden,{...embedded,clipped:true}]]){
    doc.layers=[paper,...stack];
    assert.deepEqual(preview(cfg),expected);
    assert.deepEqual(preview({...cfg,pngDepth:16},'image-export'),png);
    const hit=preview({...cfg,imageLayoutProbe:{point:[.5,.5]}});
    assert.equal(JSON.parse(hit).hit,paper.id);
    assert.throws(()=>preview({...cfg,imageLayoutProbe:{layerIds:[embedded.id]}}));
  }
  doc.layers=[paper,embedded];
  assert.throws(()=>preview(cfg));
  doc.layers=[paper,{...embedded,visible:false}];
  cfg.paint.imageDocuments.child.layers=[{...embedded,embedded:{...embedded.embedded,documentId:'main'}}];
  assert.throws(()=>preview(cfg),/循环引用/);
});

test('windowed image layers match full PNG sampling under rotation, stretch and clipping',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'arachne-placed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const [width,height]=[301,175];
  const pixels=Buffer.alloc(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const p=(y*width+x)*4;
    pixels[p]=x*7+y;pixels[p+1]=x-y*13;pixels[p+2]=x*y;pixels[p+3]=y*9+x*2;
  }
  const asset=join(dir,'placed.png');
  const layer={...base,id:'placed',scale:width/4096,asset:'source'};
  const read=(x,y,size)=>{
    const bytes=preview({assets:{source:asset},liveResolution:256,imageDocumentId:'main',
      paint:{imageDocuments:{main:documentWith([layer])}},imageWindow:[x,y,size],imageWindowOnly:true});
    assert.equal(bytes[0],87);
    return bytes.subarray(1);
  };
  for(const depth of [8,16]){
    const png=await sharp(pixels,{raw:{width,height,channels:4}})
      .toColourspace(depth===16?'rgb16':'srgb').png().toFile(asset);
    assert.equal(png.width,width);
    assert.equal((await sharp(asset).metadata()).bitsPerSample,depth);
    for(const rotation of [0,31.45,90]){
      layer.rotation=rotation;
      layer.stretch=[1.25,.81];
      if(rotation===31.45){
        const config={assets:{source:asset},imageDocumentId:'main',
          paint:{imageDocuments:{main:{...documentWith([layer]),width:4096,height:128}}}};
        const framed=preview({...config,exportColorSpace:'srgb'},'image-export');
        assert.ok(framed.equals(preview(config,'image-export')),'4K tiled placement at '+depth+' bits');
      }
      const full=read(1792,1792,512);
      assert.ok(full.some(v=>v!==0));
      for(const [x,y] of [[1,1],[103,189],[202,211],[344,201]]){
        const crop=read(1792+x,1792+y,77);
        for(let j=0;j<77;j++){
          const start=((y+j)*512+x)*4;
          assert.ok(full.subarray(start,start+77*4).equals(crop.subarray(j*77*4,(j+1)*77*4)));
        }
      }
    }
  }
});

test('pixel-aligned placed rows clip at every edge and reuse only identical local sources',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'arachne-aligned-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const width=97,height=50,pixels=Buffer.alloc(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    pixels.set([x*2,y*5,x^y,255],(y*width+x)*4);
  }
  const paths=Array.from({length:4},(_,i)=>join(dir,i+'.png'));
  const png=sharp(pixels,{raw:{width,height,channels:4}}).png();
  for(const path of paths)await png.toFile(path);
  const assets={...paths},side=64;
  const read=layers=>preview({assets,liveResolution:256,imageDocumentId:'main',
    paint:{imageDocuments:{main:documentWith(layers)}},imageWindow:[2016,2016,side],imageWindowOnly:true});
  const at=(dx,dy)=>({...base,id:'placed',asset:'0',scale:width/4096,
    x:(2016+dx+width/2)/4096,y:(2016+dy+height/2)/4096});
  for(const [dx,dy] of [[8,6],[-42,-8],[-1,48],[63,63],[-96,-49],[-97,0],[64,0]]){
    const expected=Buffer.alloc(side*side*4);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=x+dx,j=y+dy;
      if(i>=0&&i<side&&j>=0&&j<side) pixels.copy(expected,(j*side+i)*4,(y*width+x)*4,(y*width+x+1)*4);
    }
    const bytes=read([at(dx,dy)]);
    assert.equal(bytes[0],87);
    assert.ok(bytes.subarray(1).equals(expected),'offset '+[dx,dy]);
  }
  const stack=[at(8,6),at(8,6),at(-4,6),{...at(-4,6),rotation:13}]
    .map((layer,i)=>({...layer,id:'layer'+i,opacity:.34+i*.1}));
  const independent=stack.map((layer,i)=>({...layer,asset:String(i)}));
  assert.deepEqual(read(stack),read(independent));
});

test('brush tiles keep full ink coverage and separate neighbour and mask planes',()=>{
  const ink=(id,color,opacity)=>({kind:'pixel',id,visible:true,maskEnabled:false,opacity,
    strokes:[{uv:true,rect:[.4,.4,.6,.6],opacity:1,color,erase:false}]});
  const active={...ink('ink','#ff0000',0),maskEnabled:true,maskDensity:0,maskFeather:8,maskBase:0,
    maskStrokes:[{uv:true,rect:[.4,.4,.5,.6],opacity:1,value:1}]};
  const layers=[ink('below','#00ff00',.25),active,ink('above','#0000ff',.5)];
  const cfg={assets:{},imageDocumentId:'main',liveResolution:256,
    paint:{imageDocuments:{main:{width:4096,height:4096,colorSpace:'srgb',layers}}}};
  for(const side of [256,512]){
    const window=[2048-side/2,2048-side/2,side];
    const bytes=gunzipSync(preview({...cfg,imageBrushTile:{layerId:'ink',window}}));
    assert.equal(bytes.readUInt32LE(),15);
    const n=side*side;
    assert.equal(bytes.length,4+14*n*4);
    const sample=i=>bytes.readFloatLE(4+i*4);
    assert.equal(sample(3),1);
    assert.equal(sample(4*n+3),.25);
    assert.equal(sample(8*n+3),.5);
    assert.equal(sample(12*n+side/2-1),1);
    assert.equal(sample(12*n+side/2),0);
    const edge=sample(13*n+side/2);
    assert.ok(edge>0&&edge<.5);
  }
});

test('full previews reuse checked placed images within the drawing budget',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'arachne-placed-'));
  const previous={data:process.env.ARACHNE_DATA_DIR,external:process.env.ARACHNE_ALLOW_EXTERNAL_DATA};
  process.env.ARACHNE_DATA_DIR=dir;
  process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  t.after(async()=>{
    for(const [name,value] of [['ARACHNE_DATA_DIR',previous.data],['ARACHNE_ALLOW_EXTERNAL_DATA',previous.external]]){
      if(value===undefined)delete process.env[name];else process.env[name]=value;
    }
    await rm(dir,{recursive:true,force:true});
  });
  // Keep this independent of the machine's current free memory.
  const budget=ramMiB=>writeFile(join(dir,'workbench-settings.json'),
    JSON.stringify({revision:1,settings:{version:2,preferences:{studio:{budgetMode:'fixed',ramMiB}}}}));
  await budget(128);
  const {livePaint,stopLivePaint,textureCacheStats,applyPreviewBudget}=await import('../paint-live.mjs');
  t.after(stopLivePaint);
  const file=join(dir,'placed.png');
  const replace=async background=>{
    const bytes=await sharp({create:{width:128,height:96,channels:4,background}}).png().toBuffer();
    await writeFile(file+'.tmp',bytes);
    await rename(file+'.tmp',file);
    return createHash('sha256').update(bytes).digest('hex');
  };
  const asset=await replace('#26a47c');
  const layer={...base,id:'placed',asset};
  const doc=documentWith([layer]);
  const input={assets:{[asset]:file},imageDocumentId:'main',liveResolution:256,liveFormat:'rgba',
    paint:{imageDocuments:{main:doc}}};
  const render=async()=>{
    const result=await livePaint(input);
    assert.deepEqual(result,preview(input));
    return result;
  };
  const original=await render();
  const used=(await textureCacheStats()).ram;
  assert.equal(used,128*96*16);
  layer.rotation=37;
  layer.opacity=.54;
  const moved=await render();
  assert.notDeepEqual(moved,original);
  assert.equal((await textureCacheStats()).ram,used);
  doc.colorSpace='linear';
  await render();
  assert.equal((await textureCacheStats()).ram,2*used);
  doc.colorSpace='srgb';
  layer.asset=await replace('#da3761');
  await assert.rejects(livePaint(input),/指纹变化/);
  input.assets={[layer.asset]:file};
  const changed=await render();
  assert.notDeepEqual(changed,moved);
  assert.equal((await textureCacheStats()).ram,3*used);
  assert.equal((await textureCacheStats(true)).ram,0);
  assert.deepEqual(await render(),changed);
  assert.equal((await textureCacheStats()).ram,used);
  await budget(0);
  await applyPreviewBudget();
  assert.equal((await textureCacheStats()).ram,0);
  assert.deepEqual(await render(),changed);
  assert.equal((await textureCacheStats()).ram,0);
});

test('panning reuses decoded source windows, respects the memory budget and frees it on demand',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'arachne-pan-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const asset=join(dir,'pan.png'),size=512;
  const pixels=Buffer.alloc(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)pixels.set([x&255,y&255,x^y,197],(y*size+x)*4);
  await sharp(pixels,{raw:{width:size,height:size,channels:4}}).toColourspace('rgb16').png().toFile(asset);
  const config=(x,rotation=0,colorSpace='srgb')=>({
    assets:{a:asset},imageDocumentId:'main',liveResolution:256,imageWindow:[x,2016,64],imageWindowOnly:true,
    paint:{imageDocuments:{main:{...documentWith([{...base,id:'image',asset:'a',scale:size/4096,rotation}]),colorSpace}}}
  });
  const commands=[],limit=2*1024**2;
  function job(input,tileCacheBytes=limit){
    const command=input?'image-preview':'image-cache';
    commands.push({id:commands.length+1,config:{command,input,tileCacheBytes}});
  }
  job(config(2016));job();job(config(2048));job();
  job(config(2048,14));job();
  job(config(2048,14,'linear'));job();
  job(config(1860));job();job(null,0);job(config(2048),0);job(null,0);
  const sample=(x,properties={},raster={},budget=limit)=>{
    const input=config(x),layer=input.paint.imageDocuments.main.layers[0];
    Object.assign(layer,{maskEnabled:true,maskBase:0,maskRaster:{
      asset:'a',channel:'alpha',rect:[.435,.435,.565,.565],...raster
    }},properties);
    job(input,budget);job(null,budget);
    return commands.length-1;
  };
  const start=sample(2016);
  const shifted=sample(2048,{maskDensity:.78});
  const turned=sample(2048,{maskTransform:[1.01,-.16,.16,.93,-.09,.15]});
  const gray=sample(2048,{}, {channel:'gray'});
  const inverted=sample(2048,{}, {inverted:true});
  const moved=sample(2048,{}, {rect:[.43,.44,.57,.56]});
  const changed=sample(2048,{maskBase:.25});
  const small=sample(2048,{}, {},32*1024);
  const off=sample(2048,{}, {},0);
  const identity=[1,0,0,1,0,0];
  const warpSample=(x,offset)=>sample(x,{maskWarpSteps:[{
    space:identity,placement:[1,0,0,1,offset,0],from:null,
    to:{mode:'perspective',points:[[.15,.05],[.9,.13],[1,1],[0,1]]}
  }]},{channel:'gray'});
  const first=warpSample(2016,0);
  const next=warpSample(2048,0);
  const relocated=warpSample(2048,.035);
  const restored=warpSample(2048,0);
  const cleared=sample(2048,{}, {},0);
  // A placed image can reuse its unwarped source under a different
  // projection. The output must still match a fresh decode per request.
  const warped=(x,warp,budget=limit)=>{
    const input=config(x);
    input.paint.imageDocuments.main.layers[0].warp=warp;
    job(input,budget);job(null,budget);
    return commands.length-1;
  };
  const perspective={mode:'perspective',points:[[.1,.02],[.93,.07],[1,1],[0,1]]};
  const points=[[0,0],[.5,0],[1,0],[0,.5],[.52,.51],[1,.5],[0,1],[.5,1],[1,1]];
  const mesh={mode:'mesh',points};
  const baseWarp=warped(2016,perspective);
  const panWarp=warped(2030,perspective);
  const changedWarp=warped(2016,mesh);
  const smooth=warped(2030,{mode:'smooth',points,u:[0,.5,1],v:[0,.5,1]});
  const tooSmall=warped(2030,perspective,32*1024);
  const uncached=warped(2030,perspective,0);
  const bytes=execFileSync(paintToolsExecutable(),['image-preview-worker'],{
    input:commands.map(c=>JSON.stringify(c)+'\n').join(''),stdio:'pipe'
  });
  let offset=0;
  const results=commands.map(({id,config:{input}})=>{
    assert.equal(bytes.readBigUInt64LE(offset),BigInt(id));
    const field=bytes.readUInt32LE(offset+8);
    offset+=12;
    const reply=bytes.subarray(offset,offset+(field&0x3fffffff));
    offset+=reply.length;
    assert.equal(field>>>30,0,field>>>30?reply.toString():undefined);
    if(input)assert.deepEqual(reply,preview(input));
    else return Number(reply.toString());
  });
  assert.equal(offset,bytes.length);
  assert.ok(results[1]>0);
  assert.equal(results[3],results[1]);
  assert.equal(results[5],results[1]); // re-sample after rotation
  assert.ok(results[7]>results[5]); // working space is part of the key
  assert.ok(results[9]<=limit);
  assert.equal(results[10],0);
  assert.equal(results[12],0);
  // One budget for the color and raw mask planes. Density still replays.
  assert.ok(results[start]>results[1]);
  assert.equal(results[shifted],results[start]);
  for(const index of [turned,gray,inverted,moved,changed]){
    assert.ok(results[index]>results[index-2]&&results[index]<=limit);
  }
  assert.ok(results[small]<=32*1024);
  assert.equal(results[off],0);
  assert.ok(results[first]>results[1]);
  assert.equal(results[next],results[first]);
  assert.ok(results[relocated]>results[next]&&results[relocated]<=limit);
  assert.equal(results[restored],results[relocated]);
  assert.equal(results[cleared],0);
  assert.ok(results[baseWarp]>0&&results[baseWarp]<=limit);
  for(const index of [panWarp,changedWarp,smooth])assert.equal(results[index],results[baseWarp]);
  assert.equal(results[tooSmall],0);
  assert.equal(results[uncached],0);
});

test('small previews match full Adam7 decoding for placed images, bounds and mask taps',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'arachne-draft-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const width=1024,height=1024,pixels=Buffer.alloc(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const p=(y*width+x)*4;
    pixels[p]=x*7+y;pixels[p+1]=x-y*13;pixels[p+2]=x*y;
    pixels[p+3]=x<105||y>907?0:y*9+x*2;
  }
  const layer={...base,id:'placed',asset:'source',scale:.93,stretch:[1.15,.79],opacity:.91};
  const main={...documentWith([layer]),width:4096,height:4096};
  const cfg={liveResolution:256,liveFormat:'rgba',imageDocumentId:'main',paint:{imageDocuments:{main}}};
  const render=(source,bounds=false)=>preview({...cfg,assets:{source},
    ...(bounds?{imageLayoutProbe:{layerIds:[layer.id]}}:{})});
  for(const depth of [8,16]){
    const normal=join(dir,depth+'normal.png'),adam=join(dir,depth+'adam7.png');
    for(const path of [normal,adam]){
      await sharp(pixels,{raw:{width,height,channels:4}})
        .toColourspace(depth===16?'rgb16':'srgb').png({progressive:path===adam}).toFile(path);
      const meta=await sharp(path).metadata();
      assert.equal(meta.bitsPerSample,depth);
      assert.equal(meta.isProgressive,path===adam);
    }
    for(const rotation of [0,31.45,90,-162]){
      layer.rotation=rotation;
      main.colorSpace=rotation===90?'gray-g22':rotation===31.45?'display-p3':'srgb';
      const actual=render(normal);
      assert.ok(actual.some(v=>v!==0));
      assert.ok(actual.equals(render(adam)),'preview '+depth+' bits, '+rotation+'°');
      assert.deepEqual(render(normal,true),render(adam,true));
    }
    const points=[[0,0],[.5,0],[1,0],[0,.5],[.61,.55],[1,.5],[0,1],[.5,1],[1,1]];
    for(const warp of [{mode:'perspective',points:[[.22,.04],[.92,.12],[1,1],[0,1]]},
      {mode:'mesh',points},{mode:'smooth',u:[0,.5,1],v:[0,.5,1],points}]){
      layer.warp=warp;
      assert.ok(render(normal).equals(render(adam)),warp.mode+' preview at '+depth+' bits');
      // A tilted 512px window consumes a quarter of the source area.
      for(const side of [177,512]){
        const readWindow=source=>preview({...cfg,assets:{source},imageWindow:[1984,1920,side],imageWindowOnly:true});
        assert.ok(readWindow(normal).equals(readWindow(adam)),warp.mode+' tile '+side+' at '+depth+' bits');
      }
      if(warp.mode!=='smooth'){
        // The explicit profile path forces the legacy full editing grid.
        // Use a small, rotated instance so all source quadrants can land
        // in one output tile, including bilinear taps across source seams.
        const source={...layer,scale:.085,x:.48,y:.5};
        const config={assets:{source:normal},imageDocumentId:'main',
          paint:{imageDocuments:{main:{...main,height:256,layers:[source]}}}};
        const frame=preview({...config,exportColorSpace:'srgb'},'image-export');
        assert.ok(frame.equals(preview(config,'image-export')),warp.mode+' tiled export, '+depth+'-bit source');
      }
    }
    delete layer.warp;
    const mask={...base,id:'ink',kind:'pixel',maskEnabled:true,maskDensity:.71,maskBase:.31,
      maskStrokes:[{uv:true,rect:[.50,.46,.53,.55],opacity:.57,value:.77}],
      strokes:[{uv:true,rect:[0,0,1,1],opacity:.91,color:'#718aca',erase:false}]};
    const read=(source,rect)=>preview({...cfg,assets:{source},
      paint:{imageDocuments:{main:{...main,layers:[mask]}}},
      ...(rect?{imageWindow:rect,imageWindowOnly:true}:{})});
    for(const channel of ['gray','alpha']){
      mask.maskFeather=channel==='gray'?1.7:0;
      for(const rect of [[.1,.18,.84,.99],[-.8,-.6,1.25,1.86]]){
        mask.maskRaster={asset:'source',channel,inverted:channel==='alpha',rect};
        for(const region of [null,[1997,1931,101,99],[2023,2048,1,1]]){
          const actual=read(normal,region);
          assert.ok(actual.some(v=>v>0&&v<255));
          assert.ok(actual.equals(read(adam,region)),channel+' mask '+depth+' bits at '+region);
        }
      }
    }
    for(const transform of [[1,0,0,1,-.006,.001],[-1.2,0,0,-.85,1.1,.935],[1.01,-.16,.16,.93,-.09,.15]]){
      mask.maskTransform=transform;
      mask.maskFeather=1.75;
      for(const region of [null,[1981,1984,77,68]]){
        assert.ok(read(normal,region).equals(read(adam,region)),'mask '+depth+' bits after '+transform);
      }
    }
    // A linked raster mask must follow every saved transform, including
    // inverses of older warps. Compare scanline sampling to Adam7 decoding.
    const identity=[1,0,0,1,0,0];
    const perspective={mode:'perspective',points:[[.22,.04],[.92,.12],[1,1],[0,1]]};
    const first={space:identity,placement:identity,from:null,to:perspective};
    const second={space:identity,placement:identity,from:perspective,to:{mode:'mesh',points}};
    delete mask.maskTransform;
    mask.maskRaster={asset:'source',channel:'alpha',rect:[0,0,1,1]};
    const unwarped=read(normal);
    for(const steps of [[first],[first,second]]){
      mask.maskWarpSteps=steps;
      for(const region of [null,[1981,1984,77,68],[2023,2048,1,1]]){
        const actual=read(normal,region);
        if(!region)assert.ok(!actual.equals(unwarped));
        assert.ok(actual.equals(read(adam,region)),steps.length+' linked steps at '+depth+' bits, '+region);
      }
    }
  }
  // Even a clipped source with unused scanlines must validate its PNG tail.
  const normal=join(dir,'16normal.png');
  await writeFile(normal,(await readFile(normal)).subarray(0,-17));
  layer.x=1.1;
  assert.throws(()=>render(normal));
});
