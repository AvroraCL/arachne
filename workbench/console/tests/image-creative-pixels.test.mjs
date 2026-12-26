import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {constants as zlibConstants,gunzipSync,zstdCompressSync} from 'node:zlib';
import {createBrushTiles,renderBrushTile} from '../public/image-brush-tile.mjs';
import {renderBrushReference} from './brush-tile-reference.mjs';
import {bindMoveKernel,brushInputBuffer,moveKernelReady,prepareMoveKernel} from '../public/image-move-kernel.mjs';
import {pythonExecutable} from './python-runtime.mjs';
import {paintToolsPath} from '../paint-tools.mjs';
import {layoutDamage} from '../public/image-layout.mjs';
import {imageOpacityPlan} from '../public/image-opacity-plan.mjs';
import {imageDocumentOperation} from '../public/image-documents.mjs';
import {imageBlendModes,newImageAdjustment} from '../public/image-adjustments.mjs';
import {writeDisplayRGB,workingHexToLab,labToWorkingHex} from '../public/image-display-rgb.mjs';
import {createSmoothMesh,dragWarpPoint,imagePlacement,imageQuadTransform,insertWarpLine,smoothMesh,switchWarpMode,validImageWarp,warpMesh,warpPoint,warpPoints} from '../public/image-warp.mjs';
import {createImageWarpDraft,projectWarpOverlay} from '../public/uv-selection-geometry.mjs';

// Embedded Windows Python excludes the working directory. Search test helpers
// after the installed compositor and its dependencies.
const testReferences=`import sys
sys.path.append(${JSON.stringify(fileURLToPath(new URL('..',import.meta.url)))})
`;
const photoTool=paintToolsPath();
const nativePhoto = `
from pathlib import Path
import json, subprocess, sys

def native_photo(params):
    dest=Path(params['destination'])
    dest.unlink(missing_ok=True)
    manifest=dest.with_suffix('.request.json')
    manifest.write_text(json.dumps([params],default=str),encoding='utf8')
    result=subprocess.run([sys.argv[-1],'document-photo',manifest],capture_output=True,encoding='utf8')
    if result.returncode:
        raise ValueError(result.stderr.strip())

`;

test('local exact preview uses the 4K pixels for paint, low flow, tip grain, erasure and a soft mask',()=>{
  const result=JSON.parse(execFileSync(pythonExecutable(),['-B','-c',`
import tempfile, json, subprocess, time, sys
from pathlib import Path
import numpy as np
from PIL import Image,ImageDraw
from tests.python_reference.image_documents import composite_document, exact_stroke_window

def layer(id,kind,**params):
    return dict(id=id,kind=kind,opacity=1,visible=True,blend='normal',maskEnabled=False,maskBase=1,**params)

with tempfile.TemporaryDirectory() as tmp:
    tip=Path(tmp)/'tip.png'
    image=Image.new('L',(64,64),255)
    ImageDraw.Draw(image).ellipse((3,18,61,47),fill=0)
    image.save(tip)
    assets={'tip':str(tip)}
    box=[1871,1904,256]
    strokes=[
        dict(uv=True,rect=[.43,.43,.56,.53],color='#0a7ead',opacity=.65,erase=False),
        dict(uv=True,radius=.001,hardness=.8,color='#ecbd32',opacity=.7,flow=.16,spacing=.17,erase=False,
             stamps=[[.48,.49,.85],[.493,.502,.36],[.504,.504,.67]],clip=[.47,.484,.506,.52],
             polygon=[[.47,.484],[.5,.49],[.506,.52],[.476,.513]]),
        dict(uv=True,radius=.002,hardness=.75,color='#b6cafa',opacity=.8,flow=.23,spacing=.18,erase=False,
             stamps=[[.47,.5],[.49,.5],[.51,.5]],
             tip=dict(tipAsset='tip',angle=33,roundness=.65,grain=.5,scatter=.24,seed=211)),
        dict(uv=True,radius=.0017,hardness=.35,color='#000000',opacity=.85,erase=True,flow=.28,spacing=.2,
             stamps=[[.46,.494],[.48,.493],[.50,.498]]),
    ]
    # Move already painted pixels across the requested tile boundary twice, then erase.
    strokes[3:3]=[dict(transformUV=dict(rect=[0,0,1,1],offset=offset,scale=[1,1],angle=0,
                                       interpolation=sampling))
                  for offset,sampling in [([.0142,-.008],'linear'),([-.006,.012],'nearest')]]
    mask=dict(uv=True,radius=.008,hardness=.35,opacity=.8,flow=.5,spacing=.2,
              stamps=[[.48,.45],[.49,.49],[.502,.515]],value=0)
    # Keep both authored edits in the native request. The reference samples once
    # at their net displacement because adjacent whole-layer moves compose.
    combined=dict(transformUV=dict(rect=[0,0,1,1],offset=[.0142-.006,-.008+.012],
                                   scale=[1,1],angle=0,interpolation='linear'))
    reference=strokes[:3]+[combined]+strokes[5:]
    document=dict(colorSpace='srgb',layers=[layer('ink','pixel',strokes=reference)])
    document['layers'][0].update(maskEnabled=True,maskStrokes=[mask],maskFeather=5.5)
    authored=dict(document,layers=[dict(document['layers'][0],strokes=strokes)])
    start=time.perf_counter()
    full=composite_document(document,assets,4096)
    full_ms=(time.perf_counter()-start)*1000
    x,y,size=box
    target=full[y:y+size,x:x+size].copy()
    del full
    assert np.count_nonzero(target[:,:,3])>10000
    start=time.perf_counter()
    draft=exact_stroke_window(document,assets,box,None)
    tile_ms=(time.perf_counter()-start)*1000
    assert np.array_equal(draft,target),np.max(np.abs(draft.astype(int)-target))
    mask_full=composite_document(document,assets,4096,'ink')
    assert np.array_equal(exact_stroke_window(document,assets,box,'ink'),mask_full[y:y+size,x:x+size])
    del mask_full
    if Path(sys.argv[1]).is_file():
        config=dict(imageDocumentId='work',paint=dict(imageDocuments={'work':authored}),assets=assets,
                    liveResolution=1024,imageWindow=box)
        def render(request):
            return subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(request).encode())
        assert render(config)==b'W'+target.tobytes()
        mask_tile=exact_stroke_window(document,assets,box,'ink')
        assert render(dict(config,imageInspectMask='ink'))==b'W'+mask_tile.tobytes()
    start=time.perf_counter()
    low=composite_document(document,assets,1024)
    low_ms=(time.perf_counter()-start)*1000
    enlarged=np.asarray(Image.fromarray(low).resize((4096,4096),Image.Resampling.BILINEAR))
    different=int(np.count_nonzero(np.any(target!=enlarged[y:y+size,x:x+size],axis=-1)))
    assert different>700,different
    print(json.dumps(dict(changed_pixels=different,exact_ms=round(tile_ms,1),low_ms=round(low_ms,1),full_ms=round(full_ms,1))))
`,photoTool],{cwd:new URL('..',import.meta.url),encoding:'utf8',env:{...process.env,OPENBLAS_NUM_THREADS:'1'}}));
  assert.ok(result.changed_pixels>700);
  console.log(result);
});

test('native crop follows a feathered mask painted before and after fractional translation',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import exact_stroke_window, composite_document
current=[1,0,0,1,-.24328,.09215]
strokes=[dict(uv=True,rect=[.22,.29,.32,.35],opacity=1,value=1),
         dict(uv=True,rect=[.015,.39,.045,.47],opacity=.8,value=0,maskSpace=current)]
# Standalone mask requests contain only the mask record from imageDocumentInput.
doc=dict(colorSpace='srgb',layers=[dict(id='logo',maskBase=0,
    maskTransform=current,maskStrokes=strokes,maskFeather=19)])
full=composite_document(doc,{},4096,'logo')
for box in [[0,1510,256],[215,1540,256]]:
    x,y,side=box
    tile=exact_stroke_window(doc,{},box,'logo')
    ref=full[y:y+side,x:x+side]
    assert len(np.unique(ref[:,:,0]))>60
    assert np.array_equal(tile,ref)
`],{cwd:new URL('..',import.meta.url)});
});

const brushWasmURL=new URL('../public/image-move-kernel.wasm',import.meta.url);
async function loadBrushKernel(t){
  const wasm=await readFile(brushWasmURL);
  if(!moveKernelReady()){
    const fetch=t.mock.method(globalThis,'fetch',async url=>{
      assert.equal(url.href,brushWasmURL.href);
      return new Response(wasm,{headers:{'Content-Type':'application/wasm'}});
    });
    try{await prepareMoveKernel();}finally{fetch.mock.restore();}
    assert.ok(moveKernelReady());
  }
  return wasm;
}

test('changing radius or mask feather at a stationary cursor requests the matching tile size',async t=>{
  await loadBrushKernel(t);
  const windows=[];
  t.mock.method(globalThis,'fetch',async (_url,{body})=>{
    windows.push(JSON.parse(body).brushTile.window);
    return new Response(null,{status:204});
  });
  const layer={id:'ink',visible:true,opacity:1,blend:'normal',maskEnabled:true,maskFeather:0};
  const state={id:'p',doc:'d',revision:1,layer,radius:3,center:[1,1]};
  const tiles=createBrushTiles(()=>state);
  t.after(()=>tiles.dispose());
  for(const [radius,feather] of [[3,0],[90,0],[3,0],[3,32]]){
    state.radius=radius;layer.maskFeather=feather;tiles.prepare();
  }
  assert.deepEqual(windows,[[3840,3840,256],[3584,3584,512],[3840,3840,256],[3584,3584,512]]);
});

test('moving the brush between tiles preserves acknowledged ink until the native frame arrives',async t=>{
  await loadBrushKernel(t);
  const layer={id:'ink',kind:'pixel',visible:true,opacity:1,blend:'normal'};
  const request={id:'p',documentId:'d',size:4096,revision:3};
  const state={id:'p',doc:'d',revision:3,space:'srgb',layer,radius:8,center:[.5,.5],
    flatFrame:{request,pixels:new Uint8Array(4096*4096*4)}};
  const tiles=createBrushTiles(()=>state);
  const stroke={action:'stroke',layerId:'ink',target:'pixels',stroke:{stamps:[[.5,.5]],radius:.002,
    flow:1,hardness:1,opacity:1,spacing:.18,color:'#c9283f'}};
  tiles.prepare();
  const before=tiles.render([stroke]);
  assert.ok(before.pixels.some(v=>v===255));
  state.revision++;
  tiles.advance(stroke);
  for(const point of [[.8,.8],[.2,.2],[.5,.5]])tiles.prepare(point);
  const unchanged=tiles.render([{...stroke,stroke:{...stroke.stroke,opacity:0}}]);
  assert.deepEqual(unchanged.pixels,before.pixels);
  state.revision++; // An unrelated edit has no matching stroke receipt.
  assert.equal(tiles.render([stroke]),undefined);
  tiles.dispose();
});

test('rolling across brush tiles keeps all displayed ink including pressure, turns and overlaps',async t=>{
  await loadBrushKernel(t);
  const layer={id:'ink',kind:'pixel',visible:true,opacity:1,blend:'normal'};
  const state={id:'p',doc:'d',revision:3,space:'srgb',layer,empty:true,radius:10};
  const tiles=createBrushTiles(()=>state);
  t.after(()=>tiles.dispose());
  const stamps=[],images=new Map(),display=new Uint8ClampedArray(512*512*4);
  let previous;
  for(let i=0;i<=60;i++){
    const stamp=[(1838+14*Math.min(i,60-i))/4096,(2025+17*Math.sin(i*.27))/4096,(i%9+1)/10];
    tiles.prepare(stamp,true);
    stamps.push(stamp);
    const edit={action:'stroke',layerId:'ink',target:'pixels',stroke:{
      stamps:stamps.slice(),[brushInputBuffer]:stamps,radius:10/4096,flow:.35,opacity:.83,
      pressureMode:'both',hardness:.7,spacing:.18,color:'#c9283f'}};
    const patch=tiles.render([edit],previous);
    assert.ok(patch?.complete,'uncovered at '+i);
    const [x,y,w,h]=patch.box;
    for(let j=0;j<h;j++)display.set(patch.pixels.subarray(j*w*4,(j+1)*w*4),((y-1792+j)*512+x-1792)*4);
    previous=edit;
  }
  const reference=renderBrushTile({x:1792,y:1792,side:512,active:new Float32Array(512*512*4)},[previous],state,images);
  const [x,y,w,h]=reference.box;
  const expected=new Uint8ClampedArray(display.length);
  for(let j=0;j<h;j++)expected.set(reference.pixels.subarray(j*w*4,(j+1)*w*4),((y-1792+j)*512+x-1792)*4);
  assert.ok(display.some(Boolean));
  assert.ok(Buffer.from(display).equals(Buffer.from(expected)));
  // A jump larger than a tile still needs the native compositor.
  stamps.push([.84,.52,1]);
  tiles.prepare(stamps.at(-1),true);
  const jump={...previous,stroke:{...previous.stroke,stamps:stamps.slice()}};
  assert.equal(tiles.render([jump],previous)?.complete,false);
});

test('a stroke at the edge of the previous brush tile shows its available pixels',async t=>{
  await loadBrushKernel(t);
  const layer={id:'ink',visible:true,opacity:1,blend:'normal'};
  const state={id:'p',doc:'d',revision:3,space:'srgb',layer,empty:true};
  const tiles=createBrushTiles(()=>state);
  tiles.prepare([.5,.54]); // Ends at row 2496.
  tiles.prepare([.5,.45]); // New prefetch is well above the pen.
  const patch=tiles.render([{action:'stroke',layerId:'ink',target:'pixels',stroke:{
    stamps:[[.5,2494.5/4096]],radius:9/4096,flow:1,hardness:1,opacity:1,spacing:.18,color:'#d84b39'
  }}]);
  assert.equal(patch.box[1]+patch.box[3],2496);
  assert.ok(patch.pixels.some((value,index)=>index%4===3&&value>0));
  tiles.dispose();
});

test('native preview framing preserves raw, compressed and UTF-8 error payloads',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
from zlib import decompress
import numpy as np
from tests.python_reference.paint_kernel import live_preview_frame_kernel

write=live_preview_frame_kernel()
sparse=bytes(1024**2)+b'W'
dense=np.random.default_rng(242).integers(0,256,1024**2,dtype=np.uint8)
error='预览图层不存在'.encode()
pipe=BytesIO()
cases=[(b'',False,False,0),(bytes([10,87,0]),False,True,0),(sparse,False,True,2),
       (memoryview(dense),False,True,0),(error,True,True,1)]
for index,(pixels,failed,window,_) in enumerate(cases,start=2**32):
    write(pipe,index,pixels,error=failed,window=window)
pipe.seek(0)
for index,(pixels,_,_,kind) in enumerate(cases,start=2**32):
    assert int.from_bytes(pipe.read(8),'little')==index
    header=int.from_bytes(pipe.read(4),'little')
    assert header>>30==kind
    payload=pipe.read(header&0x3fffffff)
    if kind==2:
        assert len(payload)<len(pixels)//100
        payload=decompress(payload)
    assert payload==bytes(pixels)
assert not pipe.read()
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
});

test('native brush and move tiles retain plane order, crop strides and exact feather coverage',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import gzip,struct
import numpy as np
from tests.python_reference.image_filters import blur_gaussian,gaussian_box
from tests.python_reference.paint_kernel import drawing_mask_kernel,preview_wire_kernel

brush,pack=preview_wire_kernel()
rng=np.random.default_rng(32)
size,x,y,side=95,9,17,57
planes={i:rng.random((size,size,4),dtype=np.float32) for i in (0,1,2)}
base=rng.random((size,size),dtype=np.float32)
mask=drawing_mask_kernel()[1](base.reshape(-1))
corners=rng.integers(0,256,(81,92,4),dtype=np.uint8)
tiles=[corners[5:35,1:68],corners[42:12:-1,18:49],corners[::4,::-2]]
assert pack([tiles[0]])==b'W'+tiles[0].tobytes()
assert gzip.decompress(pack(tiles,True))==b''.join(tile.tobytes() for tile in tiles)

def window(pixels):
    return pixels[::-1][y:y+side,x:x+side].astype('<f4',copy=False).tobytes()
for flags,feather,descriptor in ((0,0,None),(6,0,mask),(15,4.7,mask),(12,9.3,None)):
    seen=[]
    def draw(plane,out):
        assert not out.any()
        seen.append(plane)
        out[:]=planes[plane].reshape(-1,4)
    indices=[0]+[flag for flag in (1,2) if flags&flag]
    raw=base if descriptor is not None else np.ones_like(base)
    expected=[window(planes[i]) for i in indices]
    if flags&4:
        expected.append(window(raw))
    if flags&8:
        blurred=raw.reshape(size,size,1).copy()
        blur_gaussian(blurred,*gaussian_box(feather))
        expected.append(window(blurred))
    assert gzip.decompress(brush(size,x,y,side,flags,feather,descriptor,draw))==struct.pack('<I',flags)+b''.join(expected)
    assert seen==indices

def failed(*args):
    raise LookupError('test callback error')
with np.testing.assert_raises_regex(LookupError,'test callback error'):
    brush(size,x,y,side,1,0,None,failed)
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
});

test('Rust brush contact blends against both neighbours and promotes feathered mask edits once',async t=>{
  const layer={id:'ink',opacity:.76,maskEnabled:true,maskDensity:.8,maskFeather:4};
  const state={layer,space:'srgb'},images=new Map();
  const stroke={uv:true,radius:.004,hardness:.65,opacity:.73,flow:.25,spacing:.18,stamps:[[.489,.496],[.50,.501],[.51,.504]]};
  const op=(target,patch)=>({action:'stroke',layerId:'ink',target,stroke:{...stroke,...patch}});
  const edits=[op('pixels',{color:'#bd4d33',erase:false}),op('mask',{value:.05}),
    op('pixels',{color:'#000000',erase:true,radius:.0015})];
  const oracle=JSON.parse(execFileSync(pythonExecutable(),['-B','-c',`
import base64,gzip,json,subprocess,sys
from pathlib import Path
from tests.python_reference.image_documents import brush_tile,exact_stroke_window
state, edits = json.load(sys.stdin)
def layer(id,ink,alpha):
    return dict(id=id,kind='pixel',opacity=alpha,visible=True,blend='normal',maskEnabled=False,
                strokes=[dict(uv=True,rect=[.42,.45,.55,.54],color=ink,opacity=.8,erase=False)])
ink=layer('ink','#689782',1)
ink.update(**state['layer'],maskBase=1)
doc=dict(colorSpace='srgb',layers=[layer('back','#163276',.6),ink,layer('front','#dfb072',.39)])
pack=lambda data:base64.b64encode(data).decode()
tile=brush_tile(doc,{},dict(window=[1792,1792,512],layerId='ink'))
if Path(sys.argv[1]).is_file():
    request=dict(imageDocumentId='art',paint=dict(imageDocuments={'art':doc}),assets={},liveResolution=256,
                 imageBrushTile=dict(window=[1792,1792,512],layerId='ink'))
    native=subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(request).encode())
    assert gzip.decompress(native)==gzip.decompress(tile)
    doc['layers'][-1]['blend']='multiply'
    assert not subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(request).encode())
    doc['layers'][-1]['blend']='normal'
for edit in edits:
    key='maskStrokes' if edit['target']=='mask' else 'strokes'
    ink.setdefault(key,[]).append(edit['stroke'])
pixels=exact_stroke_window(doc,{},[1920,1920,256],None)
print(json.dumps([pack(tile),pack(pixels.tobytes())]))
`,photoTool],{cwd:new URL('..',import.meta.url),input:JSON.stringify([state,edits]),encoding:'utf8'}));
  const buffer=gunzipSync(Buffer.from(oracle[0],'base64')),reference=Buffer.from(oracle[1],'base64');
  assert.equal(buffer.readUInt32LE(0),15);
  const floats=new Float32Array(buffer.buffer,buffer.byteOffset+4,(buffer.length-4)/4);
  let offset=0;
  function plane(n){const result=floats.slice(offset,offset+n*512**2);offset+=result.length;return result;}
  const tile={x:1792,y:1792,active:plane(4),below:plane(4),above:plane(4),raw:plane(1),soft:plane(1)};
  const clone=()=>Object.fromEntries(Object.entries(tile).map(([key,value])=>[key,value.slice?.()??value]));
  const nativeTile=clone();
  const asset=(w,h)=>({w,h,data:Float32Array.from({length:w*h},(_,i)=>(i%43)/42)});
  images.set('tip:speckled',asset(31,23));
  images.set('tip:packed',{w:31,h:23,data:Uint8Array.from({length:31*23},(_,i)=>i%211)});
  images.set('tip:large',{w:1024,h:1024,data:Uint8Array.from({length:1024*1024},(_,i)=>i%223)});
  images.set('texture:paper',asset(19,37));
  images.set('texture:large-paper',asset(1024,997));
  images.set('texture:narrow-paper',asset(97,4096));
  const tip={angle:37,roundness:.61,grain:.7,scatter:.42,seed:0xfffffff1};
  const route={stamps:[[.482,.477,0],[.489,.484,.75],[.496,.49,.87],[.496,.49,.23],[.507,.503],[.516,.513,.3]],
    breaks:[3],flow:.12,spacing:.11,clip:[.484,.481,.514,.512]};
  const weighted=[
    op('pixels',{...route,tip,pressureMode:'size',color:'#cd4588',preserveAlpha:true}),
    op('pixels',{...route,tip:{...tip,tipAsset:'speckled',textureAsset:'paper'},pressureMode:'both',color:'#cd4588'}),
    op('mask',{...route,tip:{...tip,tipAsset:'speckled'},pressureMode:'both',value:.16}),
    op('pixels',{...route,tip:{...tip,tipAsset:'large',textureAsset:'paper'},color:'#69a46e'}),
    op('pixels',{...route,tip:{...tip,tipAsset:'packed',textureAsset:'paper'},color:'#69a46e'}),
    op('pixels',{...route,tip:{...tip,tipAsset:'speckled',textureAsset:'large-paper'},pressureMode:'both',color:'#69a46e'}),
    op('mask',{...route,tip:{...tip,tipAsset:'speckled',textureAsset:'narrow-paper'},pressureMode:'both',value:.24}),
  ].map(edit=>{
    const expected=clone(),actual=clone();
    const patch=renderBrushReference(expected,[edit],state,images);
    assert.ok(renderBrushReference(expected,[edit],state,images,true));
    return {edit,expected,actual,patch};
  });
  const before=renderBrushReference(tile,edits,state,images);
  function check({box:[left,top,width,height],pixels}){
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const p=4*(y*width+x),q=4*((top+y-1920)*256+left+x-1920);
      for(let c=0;c<4;c++)assert.ok(Math.abs(pixels[p+c]-reference[q+c])<=1,'display byte for layered stroke at '+[left+x,top+y,c]);
    }
  }
  check(before);
  for(const edit of edits.slice(0,2))assert.ok(renderBrushReference(tile,[edit],state,images,true));
  const promoted=renderBrushReference(tile,edits.slice(2),state,images);
  check(promoted);

  const wasm=await loadBrushKernel(t);
  const symbols=WebAssembly.Module.exports(new WebAssembly.Module(wasm)).map(entry=>entry.name);
  assert.ok(symbols.includes('compose_brush_tile')&&symbols.includes('rasterize_brush_coverage_v3'));
  assert.deepEqual(renderBrushTile(nativeTile,edits,state,images),before);
  for(const edit of edits.slice(0,2))assert.ok(renderBrushTile(nativeTile,[edit],state,images,true));
  assert.deepEqual(renderBrushTile(nativeTile,edits.slice(2),state,images),promoted);
  assert.deepEqual(nativeTile,tile);
  for(const {edit,actual,expected,patch} of weighted){
    assert.deepEqual(renderBrushTile(actual,[edit],state,images),patch);
    assert.ok(renderBrushTile(actual,[edit],state,images,true));
    assert.deepEqual(actual,expected);
  }
  const {instance}=await WebAssembly.instantiate(wasm);
  const kernel=bindMoveKernel(instance.exports);
  assert.deepEqual([...kernel.brushTileOrigin([.52,.5],null,4096,512)],[1856,1792]);
  assert.deepEqual([...kernel.brushTileOrigin([.52,.5],[.5,.5],4096,512)],[1984,1792]);
  const grayState={...state,space:'gray-g22',layer:{...layer,alphaLocked:true}};
  const grayEdits=[weighted[1].edit];
  assert.deepEqual(renderBrushTile(clone(),grayEdits,grayState,images),
    renderBrushReference(clone(),grayEdits,grayState,images));
  const {edit}=weighted.at(-2);
  const transfer={linear:new Float32Array(256),byte:new Uint8Array(65536)};
  const draw=()=>kernel.brush(nativeTile,[edit],state,images,transfer);
  assert.ok(draw().pixels.some((value,i)=>i%4===3&&value>0));
  const bytes=instance.exports.memory.buffer.byteLength;
  images.set('texture:large-paper',asset(2048,2048));
  assert.ok(draw().pixels.some((value,i)=>i%4===3&&value>0));
  assert.equal(instance.exports.memory.buffer.byteLength,bytes,'source texture dimensions cannot grow the patch arena');
  const maxTip={...edit,stroke:{...edit.stroke,tip:{...edit.stroke.tip,tipAsset:'large'}}};
  const result=kernel.brush(nativeTile,[maxTip],state,images,transfer);
  assert.ok(result.pixels.some((value,i)=>i%4===3&&value>0));
});

test('feathered brush crossing tile edges agrees with an uncut preview at every published pixel',async t=>{
  await loadBrushKernel(t);
  const layer={id:'ink',opacity:1,maskEnabled:true,maskFeather:5.5};
  const state={layer,space:'srgb'},images=new Map();
  function makeTile(x,y){
    const active=new Float32Array(512*512*4);
    const raw=new Float32Array(512*512);
    for(let j=0;j<512;j++)for(let i=0;i<512;i++){
      const k=j*512+i;
      active[k*4]=.5;active[k*4+3]=1;
      raw[k]=((x+i+3*(y+j))%47)/46;
    }
    return {x,y,active,raw,soft:new Float32Array(raw.length).fill(.5)};
  }
  const edit={action:'stroke',layerId:'ink',target:'mask',stroke:{radius:14/4096,
    hardness:.55,flow:.32,opacity:.81,spacing:.17,value:0,stamps:[[.46,.46],[.5,.5],[.54,.54]]}};
  const whole=renderBrushTile(makeTile(1792,1792),[edit],state,images);
  const [x,y,w]=whole.box;
  for(const [tx,ty] of [[1952,1952],[1632,1632],[1952,1632],[1632,1952]]){
    const tile=makeTile(tx,ty);
    const part=renderBrushTile(tile,[edit],state,images,false,true);
    const [left,top,width,height]=part.box;
    assert.ok(left<=2048&&2048<left+width&&top<=2048&&2048<top+height);
    for(let row=0;row<height;row++){
      const start=((top+row-y)*w+left-x)*4;
      assert.deepEqual(part.pixels.subarray(row*width*4,(row+1)*width*4),
        whole.pixels.subarray(start,start+width*4));
    }
    assert.equal(renderBrushTile(tile,[edit],state,images,true,true),undefined);
  }
});

test('smooth net is continuous across cell boundaries and keeps invertible local coordinates',()=>{
  const mesh=createSmoothMesh(3);
  mesh.points[5]=[.63,.265];
  mesh.points[6]=[.74,.31];
  assert.ok(validImageWarp(mesh));
  const seam=mesh.u[1],epsilon=1e-5;
  const a=warpPoint(mesh,[seam-epsilon,.39]),b=warpPoint(mesh,[seam,.39]),c=warpPoint(mesh,[seam+epsilon,.39]);
  assert.ok(Math.hypot(...b.map((n,i)=>(c[i]-2*n+a[i])/epsilon))<.001);
  const local=smoothMesh([0,.167,...mesh.u.slice(1)],mesh.v,mesh);
  assert.ok(validImageWarp(local));
  for(const point of [[.257,.389],[.631,.723],[.881,.413]]){
    const roundTrip=warpPoint(local,warpPoint(local,point),true);
    assert.ok(Math.hypot(...roundTrip.map((n,i)=>n-point[i]))<1e-6);
  }
  const folded=structuredClone(local);
  folded.points[5]=[.9,.9];
  assert.equal(validImageWarp(folded),false);
});

test('warp overlay projects guides and local influence together on a mirrored canvas',()=>{
  const mesh=createSmoothMesh(5);
  mesh.points[14]=[.42,.39];
  const placement=imagePlacement({kind:'shape',shape:{width:900,height:450},x:.45,y:.62,scale:.7,
    stretch:[-1,1],rotation:32},{});
  const canvas=[0,-900,630,0,19,811];
  const project=point=>{
    const [u,v]=placement.toCanvas(point);
    return [630*v+19,-900*u+811];
  };
  const {points,lines,influence,density}=projectWarpOverlay(mesh,14,placement.parameters,canvas);
  const near=(a,b)=>a.forEach((point,i)=>point.forEach((value,axis)=>assert.ok(Math.abs(value-b[i][axis])<1e-9)));
  near(points,mesh.points.map(project));
  assert.equal(lines.length,12);
  assert.equal(density,5);
  near(lines[2],warpPoints(mesh,Array.from({length:33},(_,i)=>[.4,i/32])).map(project));
  assert.equal(influence.length,68);
  near([influence[0],influence[17],influence[34],influence[51]],
    warpPoints(mesh,[[0,0],[.8,0],[.8,.8],[0,.8]]).map(project));
  const moved=dragWarpPoint(mesh,14,[.55,.31],[.5,.3],true);
  assert.ok(Math.abs(moved.points[14][0]-.47)<1e-12);
  assert.equal(moved.points[14][1],.39);
  const legacy={mode:'mesh',points:warpMesh([[0,0],[1,0],[1,1],[0,1]])};
  const overlay=projectWarpOverlay(legacy,4,placement.parameters,canvas);
  assert.equal(overlay.lines.length,8);
  near(overlay.lines[0],[0,1,4].map(i=>project(legacy.points[i])));
  assert.deepEqual(overlay.influence,[]);
});

test('adding warp rows and columns resamples the existing surface and selects the inserted control',()=>{
  const mesh=createSmoothMesh(2);
  mesh.points[4]=[.55,.52];
  const column=insertWarpLine(mesh,'u',5);
  assert.deepEqual(column.warp.u,[0,.5,.75,1]);
  assert.equal(column.index,6);
  assert.deepEqual(column.warp.points[6],warpPoint(mesh,[.75,.5]));
  const row=insertWarpLine(column.warp,'v',column.index);
  assert.deepEqual(row.warp.v,[0,.5,.75,1]);
  assert.equal(row.index,10);
  assert.deepEqual(row.warp.points[10],warpPoint(column.warp,[.75,.75]));
  assert.ok(validImageWarp(row.warp));
  const resized=createSmoothMesh(4,row.warp);
  assert.deepEqual(resized.points[18],warpPoint(row.warp,[.75,.75]));
  assert.deepEqual(switchWarpMode('distort',resized).points,[[0,0],[1,0],[1,1],[0,1]]);
});

test('warp draft keeps the last valid position and records one history edit per drag',()=>{
  const original=createSmoothMesh(2),draft=createImageWarpDraft({mode:'distort',original});
  try{
    const before=draft.command({action:'startDrag',index:4,point:[.5,.5]});
    assert.equal(before.changed,false);
    const first=draft.move([.54,.48],false);
    const second=draft.move([.59,.54],true);
    assert.deepEqual(first.warp,dragWarpPoint(original,4,[.54,.48],[.5,.5],false));
    assert.deepEqual(second.warp,dragWarpPoint(original,4,[.59,.54],[.5,.5],true));
    assert.equal(second.canUndo,false);
    const folded=draft.move([1.1,1.1],false);
    assert.equal(folded.invalid,true);
    assert.deepEqual(folded.warp,second.warp);
    assert.equal(draft.command({action:'endDrag'}).canUndo,true);
    const undone=draft.command({action:'travel',redo:false});
    assert.deepEqual(undone.warp,original);
    assert.equal(undone.canUndo,false);
    assert.deepEqual(draft.command({action:'travel',redo:true}).warp,second.warp);
    const cleared=draft.command({action:'reset'});
    assert.equal(cleared.reset,true);
    assert.equal(cleared.changed,true);
    assert.deepEqual(draft.command({action:'travel',redo:false}).warp,second.warp);
  }finally{draft.close();}
});

test('batch warp, projective CSS placement and mesh picking agree at edges',()=>{
  const corners=[[-.08,.02],[1.04,-.06],[.95,.96],[.04,1.09]];
  const perspective={mode:'perspective',points:corners};
  const mesh={mode:'mesh',points:warpMesh(corners)};
  const points=[[0,0],[1,0],[1,1],[0,1],[.25,.25],[.5,.5],[.5,.9],[-.1,.3]];
  const width=800,height=320;
  const matrix=imageQuadTransform(point=>warpPoint(perspective,point),width,height);
  for(const warp of [perspective,mesh]){
    assert.ok(validImageWarp(warp));
    const projected=warpPoints(warp,points);
    assert.equal(projected.at(-1),null);
    const inverse=warpPoints(warp,projected.slice(0,-1),true);
    for(const [i,p] of inverse.entries())assert.ok(Math.hypot(...p.map((n,j)=>n-points[i][j]))<1e-12);
  }
  for(const [i,[u,v]] of points.slice(0,-1).entries()){
    const x=u*width,y=v*height,divisor=matrix[3]*x+matrix[7]*y+matrix[15];
    const dom=[(matrix[0]*x+matrix[4]*y+matrix[12])/divisor,(matrix[1]*x+matrix[5]*y+matrix[13])/divisor];
    const expected=warpPoint(perspective,points[i]);
    assert.ok(Math.hypot(...dom.map((n,j)=>n-expected[j]))<1e-12);
  }
});

test('group outline follows masked union and edge cleaning preserves coverage',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import composite_document
from tests.python_reference.paint_kernel import styled_source_kernel, drawing_mask_kernel
from tests.selection_reference import guided_bitmap_reply

def ink(id,parent,rect,color):
    return dict(id=id,parentId=parent,kind='pixel',visible=True,opacity=1,blend='normal',
                maskEnabled=False,maskBase=1,
                strokes=[dict(rect=rect,uv=True,color=color,opacity=1,erase=False)])

size=256
group=dict(id='root',kind='group',visible=True,opacity=.5,blend='passThrough',
           maskEnabled=True,maskBase=0,
           maskStrokes=[dict(rect=[.22,.25,.6,.75],uv=True,opacity=1,value=1)],
           styles=dict(outline=dict(enabled=True,color='#00ff00',width=80,position='outside')))
document=dict(colorSpace='srgb',layers=[group,
    ink('a','root',[.25,.25,.48,.75],'#0000ff'),ink('b','root',[.44,.25,.75,.75],'#0000ff')])
out=composite_document(document,{},size)
assert list(out[128,120])==[0,0,255,128]
assert list(out[128,157])==[0,255,0,128]
assert out[128,175,3]==0

coverage=np.array([.25,.5,.75],np.float32)
foreground=np.array([.08,.2,.55],np.float32)
pixels=np.column_stack((foreground[None,:]*coverage[:,None]+(1-coverage[:,None]),np.ones(len(coverage),np.float32)))
cleaned=np.zeros_like(pixels)
styled_source_kernel()(cleaned,[(np.arange(len(pixels)),pixels)],drawing_mask_kernel()[1](coverage),(1,1,1,1))
assert np.allclose(cleaned[:,:3],foreground*coverage[:,None],atol=1e-6)
assert np.array_equal(cleaned[:,3],pixels[:,3]*coverage)

actual=np.tile(np.clip((np.arange(size)-110)/32,0,1),(size,1))
pixel=(.15+.7*actual)*255
source=np.dstack((pixel,pixel,pixel,np.full_like(pixel,255))).astype(np.uint8)
coarse=(actual>=.5).astype(np.uint8)*255
edited=guided_bitmap_reply(coarse,dict(points=[[.50,.30],[.50,.70]],radius=28,amount=20,
    foreground=[.58,.5],background=[.42,.5]),source)
local=np.s_[78:180,110:142]
assert np.abs(edited[local]-actual[local]*255).mean()<np.abs(coarse[local]-actual[local]*255).mean()*.8
assert np.array_equal(edited[:24],coarse[:24])
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
});

test('nested drawing groups retain clipping order, pass-through masks and canvas picking',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import composite_document, layout_probe
from tests.python_reference.paint_kernel import drawing_mask_kernel
from tests.drawing_group_kernels import document_group_kernels

def ink(id, color, rect, **fields):
    return dict(dict(id=id,kind='pixel',visible=True,opacity=1,blend='normal',maskEnabled=False,
                strokes=[dict(rect=rect,uv=True,color=color,opacity=1,erase=False)]),**fields)

canvas=[0,0,1,1]
layers=[
    ink('backdrop','#0000ff',canvas),
    ink('base','#ff0000',[.4,.3,.75,.7],parentId='inner',opacity=.5),
    ink('tint','#00ff00',canvas,parentId='inner',clipped=True,blend='screen',opacity=.5),
    ink('hidden-clip','#ff00ff',canvas,parentId='inner',clipped=True,visible=False),
    dict(id='inner',parentId='outer',kind='group',visible=True,opacity=1,blend='normal',maskEnabled=False),
    dict(id='outer',kind='group',visible=True,opacity=.5,blend='passThrough',maskEnabled=True,maskBase=0,maskFeather=3,
         maskStrokes=[dict(rect=[.3,.25,.8,.75],uv=True,opacity=.5,value=1)]),
    ink('hidden-base','#ffffff',canvas,visible=False),
    ink('orphaned-tint','#ffffff',canvas,clipped=True)
]
document=dict(colorSpace='linear',layers=layers)
out=composite_document(document,{},256)
assert list(out[128,128])==[32,16,223,255],out[128,128]
assert list(out[128,70])==[0,0,255,255],out[128,70]
assert list(out[128,201])==[0,0,255,255],out[128,201]
assert layout_probe(document,{},256,dict(point=[.5,.5]))=={'hit':'tint'}
assert layout_probe(document,{},256,dict(point=[.25,.5]))=={'hit':'backdrop'}

layers[4].update(maskEnabled=True,maskBase=.6)
masked=composite_document(document,{},256)
assert list(masked[128,128])==[19,10,236,255],masked[128,128]
assert layout_probe(document,{},256,dict(point=[.5,.5]))=={'hit':'tint'}

_,mix,_=document_group_kernels()
rng=np.random.default_rng(2061)
source=rng.random((2048,4),dtype=np.float32)
group=rng.random(source.shape,dtype=np.float32)
for mask in (None,rng.random(len(source),dtype=np.float32)):
    expected=source.copy()
    expected+=(group-expected)*(.67 if mask is None else .67*mask[:,None])
    actual=source.copy()
    mix(actual,group,.67,drawing_mask_kernel()[1](mask) if mask is not None else None)
    np.testing.assert_array_equal(actual,expected)
`],{cwd:new URL('..',import.meta.url)});
});

test('native drawing scratch releases mapped planes on errors and reports allocation failures',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import numpy as np
from tests.python_reference.paint_kernel import document_stack_kernel, drawing_mask_kernel, drawing_scratch_kernel

def layer(id,kind,parentId=None,**metadata):
    return dict(id=id,kind=kind,parentId=parentId,visible=True,opacity=.8,blend='normal',**metadata)
layers=[layer('outer','group',maskEnabled=True),layer('flat','pixel','outer'),
        layer('inner','group','outer',maskEnabled=True),layer('broken','pixel','inner')]
render=document_stack_kernel()
target=np.zeros((4096*4096,4),np.float32)
visited=[]
def draw(layer,result,clipped,base,sample,local):
    assert not (clipped or base)
    assert result[31,3]==0
    visited.append(layer['id'])
    if layer['id']=='broken':
        result[-1]=[.1,.2,.3,.4]
        raise OSError('source texture unavailable')
    result[31]=[.1,.2,.3,.4]
    return 0
def read_mask(layer):
    return drawing_mask_kernel()[1](np.full(len(target),.9,np.float32))
def render_stack():
    return render(target,layers,4096,4096,'linear',draw,read_mask,None)
def temp_env(path):
    return patch.dict(os.environ,{key:str(path) for key in ('TMPDIR','TEMP','TMP')})
with TemporaryDirectory() as directory:
    folder=Path(directory)
    with temp_env(folder):
        try:
            render_stack()
        except OSError as error:
            assert str(error)=='source texture unavailable'
        else:
            raise AssertionError('source error was swallowed')
        assert visited==['flat','broken']
        assert not list(folder.iterdir())
        with drawing_scratch_kernel()(target) as plane:
            assert plane[31,3]==plane[-1,3]==0
            plane[-1]=[0,0,0,1]
        assert not list(folder.iterdir())
    visited.clear()
    with temp_env(folder/'missing'):
        try:
            render_stack()
        except RuntimeError as error:
            assert str(error).startswith('绘制图层合成失败：')
        else:
            raise AssertionError('failed allocation was ignored')
        assert visited==['flat']
        try:
            with drawing_scratch_kernel()(target):
                raise AssertionError('unexpected allocation')
        except OSError as error:
            assert str(error).startswith('无法分配绘制临时缓冲区：')
    assert not np.any(target)
`],{cwd:new URL('..',import.meta.url)});
});

test('flattened drawing groups resolve directly from the RGBA plane with exact tone gates and sampling',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import composite_tile, point_tiles
from tests.blend_reference import occupied_tiles
from tests.python_reference.paint_kernel import drawing_mask_kernel
from tests.drawing_group_kernels import document_group_kernels

composite,_,_=document_group_kernels()
count=131141
sample=131090
rng=np.random.default_rng(309)
back=rng.random((count,4),dtype=np.float32)
source=rng.random(back.shape,dtype=np.float32)
source[::4]=0
back[::7]=0
for pixels in (back,source):
    pixels[:,:3]*=pixels[:,3:]
mask=rng.random(count,dtype=np.float32)
tone=dict(source=[26,58,181,243],backdrop=[0,31,146,245])
for mode in ('normal','overlay','hue'):
    for coverage,gate in ((None,None),(mask,None),(None,tone)):
        for pick in (None,(sample,[],False),(sample,[],True)):
            expected=back.copy()
            tiles=occupied_tiles(source)
            if pick and pick[2]:
                tiles=point_tiles(tiles,pick[0])
            expected_coverage=None
            for ids,pixels in tiles:
                amount=.47 if coverage is None else .47*mask[ids,None]
                hit=composite_tile(expected,ids,pixels,amount,mode,blend_if=gate,space='display-p3',
                                   sample=pick[0] if pick and coverage is None else None)
                if hit is not None:
                    expected_coverage=hit
            actual=back.copy()
            weight=composite(actual,source,.47,mode,mask=drawing_mask_kernel()[1](coverage) if coverage is not None else None,
                             tone=gate,space='display-p3',pick=pick)
            np.testing.assert_array_equal(actual,expected)
            assert weight==expected_coverage,(weight,expected_coverage)
`],{cwd:new URL('..',import.meta.url)});
});

test('native source planes preserve cropped pixels, mask coverage, picking and checkpoint replay',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
import numpy as np
from tests.python_reference.image_documents import composite_tile
from tests.python_reference.paint_kernel import drawing_source_kernel, drawing_mask_kernel, styled_source_kernel
from tests.blend_reference import occupied_tiles

rng=np.random.default_rng(80)
draw,seed=drawing_source_kernel()
height,width=397,353
raw=rng.random((height+12,width+18,4),dtype=np.float32)
raw[::3,:,3]=0
raw[:,:,:3]*=raw[:,:,3:]
crop=raw[7:7+height,5:5+width]
flat=crop[::-1].reshape(-1,4)
back=rng.random(flat.shape,dtype=np.float32)
back[::4]=0
back[:,:3]*=back[:,3:]
coverage=rng.random(len(flat),dtype=np.float32)
mask=drawing_mask_kernel()[1](coverage)
tone=dict(source=[7,40,191,245],backdrop=[1,27,186,241])
edge=(.8,.6,.32,.74)
ids,paint=seed(flat)
assert ids.dtype==np.int32
np.testing.assert_array_equal(ids,np.flatnonzero(flat[:,3]))
alpha,rgb=paint['color']
np.testing.assert_array_equal(alpha,flat[ids,3])
np.testing.assert_array_equal(rgb,flat[ids,:3])
assert not len(seed(np.zeros((3,4),np.float32))[0])
for source in ((crop,True),(flat.reshape(height,width,4),False),(ids,alpha,rgb,None)):
    for local,clipped,gate,matte,density in ((False,False,None,None,None),
                                            (False,True,tone,edge,mask),
                                            (True,False,tone,edge,mask)):
        sample=int(ids[-7140])
        expected=back.copy()
        actual=back.copy()
        tiles=[(np.array([sample]),flat[sample:sample+1])] if local else occupied_tiles(flat)
        hits=[composite_tile(expected,index,pixels,.74,'overlay',clipped,gate,'display-p3',sample,
                             mask=density,treatment=matte) for index,pixels in tiles]
        selected=draw(actual,source,.74,'overlay',clipped,gate,'display-p3',sample,local,
                      mask=density,treatment=matte)
        assert selected==next((hit for hit in hits if hit is not None),None)
        np.testing.assert_array_equal(actual,expected)
    source_style=np.zeros_like(back)
    style_reference=np.zeros_like(back)
    styled_source_kernel()(style_reference,occupied_tiles(flat),mask,edge)
    draw(source_style,source,mask=mask,treatment=edge,store=True)
    np.testing.assert_array_equal(source_style,style_reference)

side=63
x,y=311,344
window=(512,x,y,side)
global_ids=np.sort(rng.choice(512**2,140000,replace=False)).astype(np.int32)
alpha=rng.random(len(global_ids),dtype=np.float32)
rgb=rng.random((len(global_ids),3),dtype=np.float32)*alpha[:,None]
col,row=global_ids%512-x,global_ids//512-y
inside=(0<=col)&(col<side)&(0<=row)&(row<side)
local_ids=row[inside]*side+col[inside]
premult=np.column_stack((rgb[inside],alpha[inside]))
for local in (False,True):
    sample=int(local_ids[648])
    selected=local_ids==sample if local else np.ones(len(local_ids),bool)
    actual=np.zeros((side**2,4),np.float32)
    expected=actual.copy()
    hit=composite_tile(expected,local_ids[selected],premult[selected],.41,'normal',sample=sample)
    assert hit==draw(actual,(global_ids,alpha,rgb,window),.41,sample=sample,local=local)
    np.testing.assert_array_equal(actual,expected)
`],{cwd:new URL('..',import.meta.url)});
});

test('style preparation and group masks match premultiplied pixels across native batches',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.blend_reference import occupied_tiles
from tests.python_reference.paint_kernel import styled_source_kernel, drawing_mask_kernel
from tests.drawing_group_kernels import document_group_kernels
from tests.blend_reference import clean_edge_colors

_,mix,mask_group=document_group_kernels()
prepare=styled_source_kernel()
rng=np.random.default_rng(860)
count=131072+43
source=rng.random((count,4),dtype=np.float32)
target=rng.random(source.shape,dtype=np.float32)
source[::7,3]=0
target[::11,3]=0
source[:,:3]*=source[:,3:]
target[:,:3]*=target[:,3:]
weights=rng.random(count,dtype=np.float32)
weights[::29]=0
weights[::17]=1
edge=dict(color='#edb9a4',amount=.73)
matte=np.array((.87,.48,.26),np.float32)
original=source.copy()
for pick in (None,(count-6,[],True)):
    indices=slice(None) if pick is None else slice(pick[0],pick[0]+1)
    expected=target.copy()
    expected[indices]+=(source[indices]-expected[indices])*(.71*weights[indices,None])
    actual=target.copy()
    mix(actual,source,.71,drawing_mask_kernel()[1](weights),pick)
    np.testing.assert_array_equal(actual,expected)

active=np.flatnonzero(source[:,3]>0)
expected=source.copy()
expected[active]*=weights[active,None]
actual=source.copy()
mask=drawing_mask_kernel()[1](weights)
mask_group(actual,mask)
np.testing.assert_array_equal(actual,expected)

expected=np.zeros_like(source)
expected[active]=clean_edge_colors(source[active],weights[active],edge,lambda _:matte)*weights[active,None]
actual=np.zeros_like(source)
prepare(actual,occupied_tiles(source),mask,(*matte,edge['amount']))
np.testing.assert_array_equal(actual,expected)
np.testing.assert_array_equal(source,original)

`],{cwd:new URL('..',import.meta.url)});
});

test('drawing mask extraction preserves density rounding, row order and alpha',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import ImageSurface, image_mask, composite_document
from tests.python_reference.paint_kernel import drawing_mask_kernel

dense=drawing_mask_kernel()[1]
size=384
count=size*size
values=np.random.default_rng(981).random(count,dtype=np.float32)
values[:256]=(np.arange(256,dtype=np.float32)+.5)/255
for density in (1,1-1e-9,.62):
    mask=dense(values).set_density(density)
    expected=values if density==1 else 1-density*(1-values)
    np.testing.assert_array_equal(mask(np.arange(count)[::-3]),expected[::-3])
    expected=np.rint(np.clip(expected,0,1)*255).astype(np.uint8)
    np.testing.assert_array_equal(mask.bytes(),expected)
    rgba=np.empty((count,4),np.uint8)
    rgba[:,3]=np.arange(count)%251
    mask.bytes(rgba)
    np.testing.assert_array_equal(rgba[:,:3],np.broadcast_to(expected[:,None],(count,3)))
    np.testing.assert_array_equal(rgba[:,3],np.arange(count)%251)
stroke=dict(uv=True,rect=[.21,.26,.82,.73],opacity=.76,value=.17)
for feather,transform in ((0,None),(23,None),(26,[1.01,.04,0,.99,.01,-.006])):
    layer=dict(id='mask',maskDensity=.88,maskBase=.62,maskStrokes=[stroke],maskFeather=feather)
    if transform:
        layer['maskTransform']=transform
    mask=image_mask(layer,ImageSurface(size))
    expected=np.rint(np.clip(mask(np.arange(count)),0,1)*255).astype(np.uint8).reshape(size,size)[::-1]
    pixels=composite_document(dict(colorSpace='display-p3',layers=[layer]),{},size,inspect_mask='mask')
    np.testing.assert_array_equal(pixels[:,:,0],expected)
    np.testing.assert_array_equal(pixels[:,:,3],np.full(expected.shape,255,np.uint8))
`],{cwd:new URL('..',import.meta.url)});
});

test('native edge inspection matches Pillow for every pair of image alpha and mask coverage',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_color_spaces import convert_pixels, GRAY_SPACES, profile_bytes
from tests.python_reference.image_documents import ImageSurface, framed_pixels, image_edge_view, png_bytes
from tests.python_reference.paint_kernel import document_png_kernels
from tests.selection_reference import edge_inspection_pixels as reference, selection_pixels

native=document_png_kernels()
if native is None:
    print('unbuilt')
    raise SystemExit(0)

axis=np.arange(256,dtype=np.uint8)
rgba=np.random.default_rng(193).integers(0,256,(256,256,4),dtype=np.uint8)
rgba[:,:,3]=axis[:,None]
mask=np.broadcast_to(axis,(256,256))
for image,coverage in ((rgba,mask),(rgba[::-1,1:-1][1:-1],mask[::-1,1:-1][1:-1]),
                       (rgba[::2,::-2],mask[::2,::-2])):
    size=len(image)
    for mode in ('black','white','overlay','coverage'):
        source=None if mode=='coverage' else image
        expected=reference(source,coverage,mode)
        actual=native[3](source,size,(size,size),(0,0,4096,4096),(coverage,(0,0)),mode,None)
        assert actual==png_bytes(expected)

gray=rgba.copy()
gray[:,:,:3]=rgba[:,:,:1]
document_shapes=({},dict(width=104,height=96,frame=[64,128,1664,1536]),
    dict(width=150,height=70,frame=[128,512,2816,1216]),
    dict(width=1777,height=741,frame=[534.25,1563.5,1777,741]))
regions=(None,{'rect':[.1,.18,.79,.9],'feather':21},
         {'rect':[.5,.5,.5001,.5001]}, {'rect':[.08,.12,.83,.91],
         'polygon':[[.08,.25],[.4,.12],[.83,.59],[.43,.91]]})
for space,image in (('srgb',rgba),('linear',rgba[::-1]),('display-p3',rgba),('gray-linear',gray)):
    for shape in document_shapes:
        document=dict(colorSpace=space,**shape)
        for selection in regions:
            mask=selection_pixels(ImageSurface(256),selection) if selection else np.full((256,256),255,np.uint8)
            with patch('tests.python_reference.image_documents.composite_document',return_value=image):
                for mode in ('black','white','overlay','original'):
                    if mode=='overlay' and space in GRAY_SPACES:
                        data=convert_pixels(image,profile_bytes(space),profile_bytes('srgb'))
                        tag='srgb'
                    else:
                        data,tag=image,space
                    valid=data if mode=='original' else reference(data,mask,mode)
                    expected=png_bytes(framed_pixels(valid,document,limit=256),tag)
                    actual=image_edge_view(document,{},256,{'view':mode,'selection':selection})
                    assert actual==expected,(space,shape,selection,mode)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare inspection pixels');
  else assert.equal(outcome.trim(),'native');
});

test('native edge tools retain selection bytes, swatch fallbacks and premultiplied alpha',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from tests.python_reference.image_documents import composite_document, ImageSurface
from tests.python_reference.paint_kernel import edge_stencil_kernel, guided_selection_kernel, styled_source_kernel, drawing_mask_kernel
from tests import selection_reference as reference

if guided_selection_kernel() is None or styled_source_kernel() is None or edge_stencil_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

turns = [(131.24295,183.46702),(76.4887,179.08999),(227.63395,174.39211),
         (219.18471,223.80202),(91.89552,189.08228),(141.29506,66.26962)]
for radius,gesture in ((2,[(0.25,0.75)]),(5,[(21,12),(8.5,8.5),(22,1)]),
                       (86,turns),(138,[(21,120),(72.5,12),(23,220),(0,220)])):
    mask=Image.new('L',(256,256))
    draw=ImageDraw.Draw(mask)
    if len(gesture)>1:
        draw.line(gesture,fill=255,width=round(radius*1.6),joint='curve')
    tip=radius*.8
    for x,y in gesture:
        draw.ellipse((x-tip,y-tip,x+tip,y+tip),fill=255)
    expected=np.asarray(mask.filter(ImageFilter.GaussianBlur(radius*.12)))
    np.testing.assert_array_equal(edge_stencil_kernel()(gesture,(256,256),radius),expected)

size=512
rng=np.random.default_rng(450)
y,x=np.mgrid[:size,:size]
amount=np.clip((x-244+12*np.cos(y/31))/26,0,1)
rgb=np.array([45,79,114])+(np.array([217,155,66])-np.array([45,79,114]))*amount[:,:,None]
rgb+=rng.integers(-4,5,rgb.shape)
alpha=np.where(x<251,255,np.clip((x-251)*9,0,255)).astype(np.uint8)
guide=np.dstack((rgb,alpha)).astype(np.uint8)
guide[256,240,3]=0
source=np.clip((x-246)*37,0,255).astype(np.uint8)
settings=dict(points=[[.48,0],[.51,.5],[.49,1]],radius=35,amount=19)
for options in ({},{'foreground':[.62,.5],'background':[.4,.5]},
                {'foreground':[240.5/size,256.5/size],'amount':-24},{'amount':0}):
    edge={**settings,**options}
    reversed_guide=guide[::-1].copy()[::-1]
    expected=reference.refine_local_edge(source.copy(),edge,guide)
    actual=reference.guided_bitmap_reply(source,edge,reversed_guide)
    np.testing.assert_array_equal(actual,expected)
    np.testing.assert_array_equal(actual[alpha==0],source[alpha==0])
    assert np.count_nonzero(actual!=source)>100
calls=[]
def read(left,top,width,height):
    calls.append((left,top,width,height))
    return guide[top:top+height,left:left+width]
edge=dict(points=[[.48,.25],[.51,.5],[.49,.72]],radius=35,amount=19,
          foreground=[1,.5],background=[.4,.5])
expected=reference.refine_local_edge(source.copy(),edge,guide)
actual=reference.guided_bitmap_reply(source[::-1].copy()[::-1],edge,read)
np.testing.assert_array_equal(actual,expected)
assert calls==[(183,66,141,365),(511,256,1,1),(204,256,1,1)],calls
for refine in (reference.guided_bitmap_reply,reference.refine_local_edge):
    previous=source.copy()
    with np.testing.assert_raises_regex(ValueError,'取样前景和背景'):
        refine(previous,settings,np.zeros_like(guide))
    np.testing.assert_array_equal(previous,source)

# Keep the same selection coordinates at half-texel ties, including an
# authored hole and a document frame that clips part of the original mask.
def uv(pixel):
    return (pixel+.5)/size
def ring(x0,y0,x1,y1):
    return [[uv(x0),uv(y0)],[uv(x1),uv(y0)],[uv(x1),uv(y1)],[uv(x0),uv(y1)]]
shape=dict(rect=[uv(244),uv(0),uv(492),uv(511)],
           regions=[[ring(244,0,492,511),ring(331,210,402,318)]],feather=29)
frame=[1201.7,817.8,2140.6,2104.5]
before=reference.selection_pixels(ImageSurface(size),shape)
expected=reference.refine_local_edge(before.copy(),edge,guide)
left,top,right,bottom=[int(np.ceil(value*size/4096-.5)) for value in
                       (frame[0],frame[1],frame[0]+frame[2],frame[1]+frame[3])]
expected[:top]=expected[bottom:]=0
expected[:,:left]=expected[:,right:]=0
actual,meta=reference.guided_document_reply(size,shape,edge,reversed_guide,frame=frame)
np.testing.assert_array_equal(actual,expected)
ys,xs=np.nonzero(expected)
assert meta['rect']==[xs.min()/size,ys.min()/size,(xs.max()+1)/size,(ys.max()+1)/size]
assert meta['outline']['path']
empty,meta=reference.guided_document_reply(size,shape,edge,reversed_guide,frame=[0,0,128,128])
assert meta is None and not empty.any()

points=rng.random((4096,4),dtype=np.float32)
points[:,:3]*=points[:,3:]
coverage=rng.random(4096,dtype=np.float32)
coverage[:7]=[0,.02,.021,.5,.998,.999,1]
treatment=dict(color='#ffead7',amount=.72)
matte=lambda _:np.array([1,.89,.73],np.float32)
from tests.blend_reference import clean_edge_colors as reference_cleanup
expected=reference_cleanup(points.copy(),coverage,treatment,matte)*coverage[:,None]
actual=np.zeros_like(points)
styled_source_kernel()(actual,[(np.arange(len(points)),points)],drawing_mask_kernel()[1](coverage),(*matte(None),treatment['amount']))
untreated=points*coverage[:,None]
np.testing.assert_array_equal(actual,expected)
np.testing.assert_array_equal(actual[:,3],untreated[:,3])
np.testing.assert_array_equal(actual[[0,1,5,6]],untreated[[0,1,5,6]])
assert not np.array_equal(actual[3,:3],untreated[3,:3])

layer=dict(id='badge',kind='pixel',opacity=.76,blend='normal',visible=True,maskEnabled=True,maskBase=0,
           strokes=[dict(uv=True,rect=[.12,.18,.79,.82],color='#eeccac',opacity=.68,erase=False)],
           maskStrokes=[dict(rect=[.24,.26,.65,.68],uv=True,opacity=1,value=1)],
           maskFeather=20,edgeDecontaminate=treatment)
document=dict(colorSpace='srgb',layers=[layer])
from tests.blend_reference import composite_tile as reference_blend
def reference_tile(result,ids,pixels,opacity,mode,clipped,tone,space,sample,*,mask,treatment):
    if mask is not None:
        weights=mask(ids)
        if treatment is not None:
            pixels=reference_cleanup(pixels.copy(),weights,edge,lambda _: np.asarray(treatment[:3],np.float32))
        opacity=opacity*weights[:,None]
    return reference_blend(result,ids,pixels,opacity,mode,clipped,tone,space,sample)
edge=layer['edgeDecontaminate']
def reference_source(result,source,opacity,mode,clipped,tone,space,sample,local,*,mask,treatment):
    ids,alpha,premult,window=source
    assert window is None and not local
    return reference_tile(result,ids,np.column_stack((premult,alpha)),opacity,mode,clipped,tone,space,sample,
                          mask=mask,treatment=treatment)

from tests.python_reference.paint_kernel import drawing_source_kernel
with patch('tests.python_reference.image_documents.drawing_source_kernel',return_value=(reference_source,drawing_source_kernel()[1])):
    expected=composite_document(document,{},512)
actual=composite_document(document,{},512)
np.testing.assert_array_equal(actual,expected)
untreated=composite_document(dict(document,layers=[dict(layer,edgeDecontaminate=None)]),{},512)
np.testing.assert_array_equal(actual[:,:,3],untreated[:,:,3])
assert np.count_nonzero(actual!=untreated)>100
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run edge tool parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('Rust edge inspection preserves the cropped original, matte and overlay PNGs',
     {skip:!existsSync(photoTool)},()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import json,subprocess,sys
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
from tests.python_reference.image_documents import png_bytes
from tests.python_reference.paint_worker import live_pixels

with TemporaryDirectory() as folder:
    path=Path(folder)/'覆盖图.png'
    coverage=np.zeros((4096,4096),np.uint8)
    coverage[1025:2874,990:3163]=173
    coverage[1530:2470,1475:2177]=47
    path.write_bytes(png_bytes(coverage))
    outer=[[.29,.28],[.72,.31],[.73,.63],[.32,.68]]
    hole=[[.46,.46],[.53,.44],[.55,.56],[.45,.54]]
    bounds=[.29,.28,.73,.68]
    selections=[
        None,dict(rect=[.5,.5,.5001,.5001]),dict(rect=bounds,feather=23),
        dict(rect=bounds,regions=[[outer,hole]],feather=19),
        dict(rect=bounds,coverage='soft',feather=23),
    ]
    strokes=[dict(uv=True,rect=[.18,.31,.8,.67],opacity=.67,color='#729ac4',erase=False),
             dict(uv=True,rect=[.34,.43,.61,.73],opacity=.4,color='#e57642',erase=False)]
    layer=dict(id='pixels',kind='pixel',visible=True,opacity=1,maskEnabled=False,
               blend='normal',strokes=strokes)
    for space in ('linear','display-p3','gray-linear'):
        doc=dict(width=1777,height=956,frame=[672.25,1234.5,2587.75,1632.5],colorSpace=space,layers=[layer])
        for view in ('original','black','white','overlay'):
            for selection in selections[:1] if view=='original' else selections:
                config=dict(imageDocumentId='art',assets={'soft':str(path)},liveResolution=1024,
                            paint=dict(imageDocuments={'art':doc}),imageEdgeView=dict(view=view,selection=selection))
                native=subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(config).encode())
                expected=live_pixels(config)
                assert native==expected,(space,view,selection)
`,photoTool],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
});

test('native blends match the color modes exposed by the workbench, including masked and clipped tiles',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import json,sys
import numpy as np
from tests.blend_reference import blend_rgb as reference_rgb, composite_tile as reference
from tests.python_reference.image_documents import composite_tile
from tests.python_reference.paint_kernel import BLEND_MODE_CODES, blend_rgb_kernel, composite_tile_kernel

blend_rgb=blend_rgb_kernel()
if blend_rgb is None or composite_tile_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
names=json.load(sys.stdin)
assert set(names)==set(BLEND_MODE_CODES)
rng=np.random.default_rng(539)
base=rng.random((19,71,3),dtype=np.float32)
source=rng.random((19,71,3),dtype=np.float32)
edges=[[0,0,0],[1,1,1],[.5,.5,.5],[1,0,0],[0,1,0],[0,0,1],[.25,.5,.75]]
base[0,:7]=edges
source[0,:7]=edges[::-1]
target=rng.random((2816,4),dtype=np.float32)
target[::23,3]=0
target[::13,3]=1
target[:,:3]*=target[:,3:]
ids=np.arange(11,2703,2,dtype=np.intp)
ink=rng.random((len(ids),4),dtype=np.float32)
ink[::13,3]=0
ink[::17,3]=1
ink[:,:3]*=ink[:,3:]
weights=rng.random((len(ids),1),dtype=np.float32)
weights[:3,0]=[0,1,0.5]
tone=dict(source=[17,65,211,241],backdrop=[11,11,187,231])

for mode in names:
    expected=reference_rgb(base,source,mode)
    actual=blend_rgb(base,source,mode)
    np.testing.assert_array_equal(actual,expected,err_msg=mode)
    np.testing.assert_array_equal(blend_rgb(base[::-1],source[::-1],mode),expected[::-1])
    for clipped in (False,True):
        for opacity,gates,sample in ((.72,None,None),(weights,None,None),
                                     (weights,tone,int(ids[211])),(.72,tone,None)):
            expected=target.copy()
            ref=reference(expected,ids,ink,opacity,mode,clipped,gates,'srgb',sample)
            actual=target.copy()
            value=composite_tile(actual,ids,ink,opacity,mode,clipped,gates,'srgb',sample)
            assert value==ref, (mode,value,ref)
            np.testing.assert_array_equal(actual,expected,err_msg=mode)
            if clipped:
                np.testing.assert_array_equal(actual[:,3],target[:,3])

print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',input:JSON.stringify(imageBlendModes)});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare every image blend mode');
  else assert.equal(outcome.trim(),'native');
});

test('native tone gates match soft and hard thresholds and canvas pick coverage',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import composite_tile
from tests.python_reference.paint_kernel import composite_tile_kernel
from tests.blend_reference import composite_tile as reference
if composite_tile_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(401)
size=8192
target=rng.random((size,4),dtype=np.float32)
target[::17,3]=0
target[::13,3]=1
target[:256,:3]=np.arange(256,dtype=np.float32)[:,None]/255
target[:256,3]=1
target[:,:3]*=target[:,3:]
ids=np.arange(1,size,2,dtype=np.intp)
pixels=rng.random((len(ids),4),dtype=np.float32)
pixels[:64,:3]=[.125,.25,.5]
pixels[:64,3]=np.tile([.25,.5,.75,1],16)
pixels[:,:3]*=pixels[:,3:]
weights=rng.random((len(ids),1),dtype=np.float32)
weights[::19]=0
tones=[
    dict(source=[55,94,194,240],backdrop=[0,0,255,255]),
    dict(source=[0,0,255,255],backdrop=[30,30,210,210]),
    dict(source=[19,19,210,242],backdrop=[34,80,198,226]),
    dict(source=[124,124,124,124],backdrop=[10,50,200,240]),
]
for space in ('srgb','display-p3','gray-g22','gray-linear','rec2020','linear','eci-rgb-v2','prophoto-rgb'):
    for i,tone in enumerate(tones):
        for clipped in (False,True):
            for sample in (None,-1,4,127,255,621):
                mode=('normal','overlay','color','softLight')[i]
                opacity=.67 if i%2==0 else weights
                expected,actual=target.copy(),target.copy()
                ref=reference(expected,ids,pixels,opacity,mode,clipped,tone,space,sample)
                result=composite_tile(actual,ids,pixels,opacity,mode,clipped,tone,space,sample)
                assert result==ref, (i,space,sample,result,ref)
                np.testing.assert_array_equal(actual,expected,err_msg=(i,space,clipped,sample))
                if clipped:
                    np.testing.assert_array_equal(actual[:,3],target[:,3])
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare fused tone gates');
  else assert.equal(outcome.trim(),'native');
});

test('clipped drawing tile respects mask coverage and cleans the edge before blend-if',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import blend_image_tiles
from tests.python_reference.paint_kernel import composite_tile_kernel, drawing_mask_kernel
from tests.blend_reference import clean_edge_colors, composite_tile

if composite_tile_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
back=np.zeros((12,4),np.float32)
back[3]=[.18,.28,.32,.6]
back[6]=[.4,.4,.4,1]
back[10]=[.2,.1,.05,.5]
ids=np.array([1,3,6,10,11],np.intp)
ink=np.array([[.4,.3,.3,.6],[.3,.2,.15,.8],[.4,.3,.7,1],[.3,.2,.3,.9],[.6,.5,.3,1]],np.float32)
coverage=np.zeros(len(back),np.float32)
coverage[ids]=[.1,.41,.8,.25,.99]
edge=dict(color='#eac69f',amount=.72)
tone=dict(source=[0,77,181,247],backdrop=[0,63,211,239])
layer=dict(id='clipped',opacity=.73,blend='overlay',blendIf=tone,edgeDecontaminate=edge)
def color(_):
    return np.array([.82,.59,.31],np.float32)

for sample,point_only in ((3,False),(1,True),(3,True),(10,True)):
    visible=ids[back[ids,3]>0]
    if point_only:
        visible=visible[visible==sample]
    source=ink.copy()
    expected=back.copy()
    cleaned=clean_edge_colors(ink[np.searchsorted(ids,visible)],coverage[visible],edge,color)
    expected_alpha=composite_tile(expected,visible,cleaned,layer['opacity']*coverage[visible,None],
                                  layer['blend'],True,tone,'display-p3',sample)
    picked=[]
    actual=back.copy()
    blend_image_tiles(actual,layer,[(ids,source)],drawing_mask_kernel()[1](coverage),'display-p3',clipped=True,
                      pick=(sample,picked,point_only),color=color)
    np.testing.assert_array_equal(actual,expected)
    np.testing.assert_array_equal(source,ink)
    assert picked==([('clipped',expected_alpha)] if expected_alpha else [])
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare clipped mask and edge colors');
  else assert.equal(outcome.trim(),'native');
});

test('native spatial filters match masked blur and threshold sharpening without changing USM alpha',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_documents import apply_spatial_filter, ImageSurface
from tests.python_reference.paint_kernel import spatial_filter_kernel, drawing_mask_kernel
from tests.spatial_filter_reference import spatial_filter as reference

if spatial_filter_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(434)
size=144
surface=ImageSurface(size)
pixels=np.zeros((size,size,4),np.float32)
pixels[17:128,13:126]=rng.random((111,113,4),dtype=np.float32)
pixels[39:93,51:92]=[.41,.23,.66,.64]
pixels[:,:,:3]*=pixels[:,:,3:]
weights=rng.random(size*size,dtype=np.float32)
weights[::6]=0
weights[::17]=1
pixels=pixels.reshape(-1,4)
params=[dict(type='gaussianBlur',radius=42),dict(type='unsharpMask',radius=58,amount=170,threshold=53),
        dict(type='unsharpMask',radius=72,amount=275,threshold=0)]
for space in ('srgb','display-p3','gray-g22','gray-linear','linear','eci-rgb-v2','rec2020'):
    for setup in params:
        for blend in ('normal','overlay','luminosity'):
            for clipped,masked in [(False,False),(False,True),(True,True)]:
                layer=dict(adjustment=setup,opacity=.58,blend=blend,maskEnabled=masked)
                expected,actual=pixels.copy(),pixels.copy()
                reference(expected,layer,surface.uv_shape,space,clipped,weights if masked else None)
                with patch('tests.python_reference.image_documents.image_mask',return_value=drawing_mask_kernel()[1](weights)):
                    apply_spatial_filter(actual,layer,surface,space,clipped)
                np.testing.assert_array_equal(actual,expected,err_msg=(space,setup,blend,clipped,masked))
                if setup['type']=='unsharpMask' or clipped:
                    np.testing.assert_array_equal(actual[:,3],pixels[:,3])
                if masked:
                    np.testing.assert_array_equal(actual[weights==0],pixels[weights==0])
                assert np.any(pixels!=actual)

for setup,source in [(dict(type='gaussianBlur',radius=0),pixels),
                     (dict(type='unsharpMask',radius=37,amount=0,threshold=0),pixels),
                     (dict(type='unsharpMask',radius=37,amount=200,threshold=255),pixels),
                     (dict(type='gaussianBlur',radius=31),np.zeros_like(pixels))]:
    actual=source.copy()
    layer=dict(adjustment=setup,opacity=1,blend='normal',maskEnabled=True)
    with patch('tests.python_reference.image_documents.image_mask',side_effect=AssertionError('evaluated mask for a no-op')):
        apply_spatial_filter(actual,layer,surface,'srgb',False)
    np.testing.assert_array_equal(actual,source)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare spatial filter compositing');
  else assert.equal(outcome.trim(),'native');
});

test('native point adjustments match stored color ranges, ramps and next-to-boundary pixels',t=>{
  const cases=[
    {...newImageAdjustment('brightnessContrast'),brightness:27,contrast:100},
    {...newImageAdjustment('brightnessContrast'),brightness:-48,contrast:-69},
    {...newImageAdjustment('hueSaturation'),hue:167,saturation:34,lightness:-12},
    {...newImageAdjustment('hueSaturation'),hue:-143,saturation:-55,lightness:27,range:'custom',center:357,width:24,falloff:31},
    {...newImageAdjustment('hueSaturation'),hue:113,saturation:15,lightness:9,range:'green',falloff:0},
    {...newImageAdjustment('gradientMap'),shadow:'#1c3d67',middle:'#fa7005',highlight:'#e8cfc4',midpoint:23},
    {...newImageAdjustment('gradientMap'),shadow:'#ce1f82',middle:'#1bda07',highlight:'#fafafb',midpoint:99,reverse:true},
    {...newImageAdjustment('curves'),points:{rgb:[[0,0],[34,52],[145,117],[255,252]],
      red:[[0,5],[31,80],[158,12],[255,252]],green:[[0,5],[30,84],[255,222]],blue:[[0,0],[255,255]]}},
    newImageAdjustment('invert'),{type:'posterize',steps:8},{type:'posterize',steps:256}
  ];
  for(const method of ['relative','absolute']){
    const params=newImageAdjustment('selectiveColor');params.method=method;
    Object.values(params.tones).forEach((tone,i)=>Object.assign(tone,{cyan:19-i*11,magenta:-51+i*16,yellow:70-i*15,black:23-i*8}));
    cases.push(params);
  }
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import json,sys
import numpy as np
from tests.adjustment_reference import adjust_rgb
from tests.python_reference.paint_kernel import adjustment_kernels
if adjustment_kernels() is None:
    print('unbuilt')
    raise SystemExit(0)

native,_=adjustment_kernels()
rng=np.random.default_rng(333)
pixels=rng.random((131072,3),dtype=np.float32)
edges=np.linspace(0,1,4096,dtype=np.float32)
pixels[:4096]=np.repeat(edges[:,None],3,axis=1)
pixels[4096:8192]=np.column_stack((edges,np.nextafter(edges,1),np.nextafter(edges,0)))
pixels[8192:8199]=[[0,0,0],[1,1,1],[.5,.5,.5],[1,0,0],[0,1,0],[0,0,1],[.25,.5,.75]]
for params in json.load(sys.stdin):
    expected=adjust_rgb(pixels,params)
    np.testing.assert_array_equal(native(pixels,params),expected,err_msg=repr(params))
    np.testing.assert_array_equal(native(pixels[8191:7000:-3],params),expected[8191:7000:-3])
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',input:JSON.stringify(cases)});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare point adjustments');
  else assert.equal(outcome.trim(),'native');
});

test('native levels, exposure, balance and curve tables preserve color adjustment values',t=>{
  const cases=[
    ...[.1,.5,.83,1,1.17,2,5].flatMap(gamma=>[
      {...newImageAdjustment('levels'),gamma,inputBlack:19,inputWhite:227,
        outputBlack:9,outputWhite:249},
      {...newImageAdjustment('levels'),gamma,channel:'green',inputBlack:153,inputWhite:220,
        outputBlack:249,outputWhite:23},
      {type:'exposure',gamma,exposure:-.7,offset:.08},
      {type:'exposure',gamma,exposure:1.5,offset:-.05}
    ]),
    {type:'blackWhite',red:21,green:72,blue:7},
    {type:'blackWhite',red:-46,green:155,blue:50}
  ];
  for(const preserve of [true,false]){
    const balance=newImageAdjustment('colorBalance');balance.preserve=preserve;
    balance.tones.shadows={red:-22,green:75,blue:-41};
    balance.tones.midtones={red:80,green:-30,blue:40};
    balance.tones.highlights={red:42,green:37,blue:-26};
    cases.push(balance);
  }
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import json,sys
import numpy as np
from tests.adjustment_reference import adjust_rgb, reference_curve_lut
from tests.python_reference.paint_kernel import adjustment_kernels, curve_lut_kernel

if curve_lut_kernel() is None or adjustment_kernels() is None:
    print('unbuilt')
    raise SystemExit(0)
native,_=adjustment_kernels()
curve_lut=curve_lut_kernel()
rng=np.random.default_rng(365)
pixels=rng.random((131072,3),dtype=np.float32)
pixels[:4096]=np.linspace(0,1,4096,dtype=np.float32)[:,None]
pixels[4096:8192]=np.linspace(0,1.3,4096,dtype=np.float32)[:,None]
pixels[8192:12288]=np.nextafter(pixels[:4096],1)

def compare(actual,expected):
    if sys.platform=='darwin':
        np.testing.assert_array_equal(actual,expected)
    else:
        # The NumPy BLAS and powf implementations can round differently
        # across platforms. The working range is normalized to [0,1].
        np.testing.assert_allclose(actual,expected,rtol=0,atol=4*np.finfo(np.float32).eps)

for params in json.load(sys.stdin):
    for sample in (pixels,pixels[8192:64:-7],pixels[:1]):
        # The compositor supplies packed RGB. Strided views in the BLAS
        # reference can select a different accumulation order for black/white.
        expected=adjust_rgb(np.ascontiguousarray(sample),params)
        try:
            compare(native(sample,params),expected)
        except AssertionError as err:
            raise AssertionError(params) from err

for i in range(48):
    interior=sorted(rng.choice(np.arange(1,255),size=i%15,replace=False))
    points=tuple(zip([0,*interior,255],rng.integers(0,256,len(interior)+2)))
    np.testing.assert_array_equal(curve_lut(points),reference_curve_lut(points))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',input:JSON.stringify(cases)});
  if(outcome.trim()==='unbuilt')t.skip('build the extended native paint kernel to compare these color adjustments');
  else assert.equal(outcome.trim(),'native');
});

test('native layer adjustments preserve alpha, working space and mask weights in place',t=>{
  const balance=newImageAdjustment('colorBalance');
  balance.tones.midtones={red:43,green:-19,blue:8};
  const selective=newImageAdjustment('selectiveColor');
  selective.tones.blue={cyan:26,magenta:34,yellow:-57,black:19};
  const specs=[
    {...newImageAdjustment('brightnessContrast'),contrast:58,brightness:-39},
    {...newImageAdjustment('hueSaturation'),hue:54,range:'blue',saturation:33,falloff:23},
    {...newImageAdjustment('gradientMap'),shadow:'#231540',middle:'#89a2c9',highlight:'#f1fdab',reverse:true},
    {...newImageAdjustment('curves'),points:{rgb:[[0,0],[91,126],[255,255]],
      red:[[0,24],[255,222]],green:[[0,0],[255,255]],blue:[[0,6],[255,254]]}},
    {...newImageAdjustment('levels'),gamma:1.17,channel:'blue',inputBlack:16,inputWhite:227},
    {...newImageAdjustment('exposure'),exposure:-.51,offset:.032,gamma:1.5},
    newImageAdjustment('blackWhite'),newImageAdjustment('invert'),newImageAdjustment('posterize'),balance,selective
  ];
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import json,sys
import numpy as np
from tests.python_reference.image_documents import apply_adjustment, ImageSurface
from tests.blend_reference import blend_rgb
from tests.python_reference.image_color_spaces import decode,encode
from tests.python_reference.paint_kernel import adjustment_kernels, drawing_mask_kernel
from tests.adjustment_reference import neutral_adjustment

if adjustment_kernels() is None:
    print('unbuilt')
    raise SystemExit(0)

surface=ImageSurface(96)
rng=np.random.default_rng(393)
pixels=rng.random((96*96,4),dtype=np.float32)
pixels[::13,3]=0
pixels[::17,3]=1
pixels[:48,:3]=[.25,.5,.75]
pixels[:48,3]=np.tile(np.array([.25,.5,1],np.float32),16)
pixels[:,:3]*=pixels[:,3:]
weights=rng.random(len(pixels),dtype=np.float32)
weights[::4]=0
weights[::11]=1
specs=json.load(sys.stdin)
point,_=adjustment_kernels()
def reference(pixels,params,mode,space,weights=None):
    if mode=='normal' and neutral_adjustment(params):
        return pixels.copy()
    out=pixels.copy()
    ids=np.flatnonzero((pixels[:,3]>0) if weights is None else (pixels[:,3]>0)&(weights>0))
    back=pixels[ids]
    a=back[:,3:]
    rgb=back[:,:3]/a
    encoded=space!='linear' and params['type']!='exposure'
    adjusted=point(encode(rgb,space) if encoded else rgb,params)
    if encoded:
        adjusted=decode(adjusted,space)
    mixed=blend_rgb(rgb,adjusted,mode)*a
    opacity=.73 if weights is None else .73*weights[ids,None]
    out[ids,:3]=back[:,:3]+(mixed-back[:,:3])*opacity
    return out

for space in ('srgb','display-p3','gray-g22','linear','gray-linear','rec2020','prophoto-rgb','eci-rgb-v2'):
    for i,params in enumerate(specs):
        for masked in (False,True):
            mode=('normal','color','overlay','screen','softLight','luminosity')[i%6]
            layer=dict(adjustment=params,opacity=.73,blend=mode,maskEnabled=masked)
            expected=reference(pixels,params,mode,space,weights if masked else None)
            actual=pixels.copy()
            with patch('tests.python_reference.image_documents.image_mask',return_value=drawing_mask_kernel()[1](weights)):
                apply_adjustment(actual,layer,surface,space)
            np.testing.assert_array_equal(actual,expected,err_msg=(space,params['type'],masked))
            np.testing.assert_array_equal(actual[:,3],pixels[:,3])
            np.testing.assert_array_equal(actual[pixels[:,3]==0],pixels[pixels[:,3]==0])
            if masked:
                np.testing.assert_array_equal(actual[weights==0],pixels[weights==0])

params=next(p for p in specs if p['type']=='curves')
layer=dict(adjustment=params,opacity=.73,blend='normal',maskEnabled=True)
long=np.tile(pixels,(16,1))
mask=np.tile(weights,16)
expected=reference(long,params,'normal','display-p3',mask)
with patch('tests.python_reference.image_documents.image_mask',return_value=drawing_mask_kernel()[1](mask)):
    apply_adjustment(long,layer,surface,'display-p3')
np.testing.assert_array_equal(long,expected)

identity=dict(type='brightnessContrast',brightness=0,contrast=0)
layer=dict(adjustment=identity,opacity=.73,blend='normal',maskEnabled=True)
actual=pixels.copy()
with patch('tests.python_reference.image_documents.image_mask',side_effect=AssertionError('sampled an identity layer')):
    apply_adjustment(actual,layer,surface,'srgb')
np.testing.assert_array_equal(actual,pixels)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',input:JSON.stringify(specs)});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare fused adjustment layers');
  else assert.equal(outcome.trim(),'native');
});


// Independent reference for authored mask ordering, coordinates and clip coverage.
const documentMaskReference = `
from itertools import groupby
from tests.python_reference.image_documents import IDENTITY_MASK, mask_grid, translated_mask_surface
from tests.gradient_reference import gradient_amount
from tests.warp_reference import warp_map
from tests.python_reference.image_filters import blur_gaussian, gaussian_box
from tests.python_reference.paint_surface import iter_strokes

def affine_to(u,v,space):
    a,b,d,e,x,y=space
    determinant=a*e-b*d
    return (e*(u-x)-d*(v-y))/determinant,(-b*(u-x)+a*(v-y))/determinant

def affine_from(u,v,space):
    a,b,d,e,x,y=space
    return a*u+d*v+x,b*u+e*v+y

def sparse_uv(mask,grid,u,v):
    ids,alpha,value=mask
    side,raster,left,bottom=grid
    x,y=u*raster-.5-left,(1-v)*raster-.5-bottom
    col,row=np.floor(x).astype(int),np.floor(y).astype(int)
    fx,fy=x-col,y-row
    a,b=np.zeros(len(u),np.float32),np.zeros(len(u),np.float32)
    for iy,wy in ((row,1-fy),(row+1,fy)):
        for ix,wx in ((col,1-fx),(col+1,fx)):
            keep=(iy>=0)&(iy<side)&(ix>=0)&(ix<side)
            wants=iy[keep]*side+ix[keep]
            found=np.minimum(np.searchsorted(ids,wants),len(ids)-1)
            present=ids[found]==wants
            a[keep]+=alpha[found]*present*wx[keep]*wy[keep]
            b[keep]+=value[found]*present*wx[keep]*wy[keep]
    return a,b

def reference_document_mask(layer,surface):
    side=surface.uv_shape[0]
    identity=IDENTITY_MASK
    base=layer.get('maskBase',1)
    density=layer.get('maskDensity',1)
    current=tuple(layer.get('maskTransform',identity))
    steps=[(step['space'],step['placement'],warp_map(step['to'],True),warp_map(step['from'],False))
           for step in layer.get('maskWarpSteps',[])]
    def authored(edit):
        return tuple(edit.get('maskSpace',identity)),edit.get('maskWarpIndex',0)
    def mapping(ids,space,index):
        u,v=affine_to(*surface._texel_uv(ids),current)
        for frame,placement,inverse,forward in reversed(steps[index:]):
            x,y=affine_to(*affine_from(u,v,frame),placement)
            x,y,keep=inverse(x,y)
            keep &=(x>=-1e-9)&(x<=1+1e-9)&(y>=-1e-9)&(y<=1+1e-9)
            if keep.any():
                x,y,valid=forward(x[keep],y[keep])
                selected=np.flatnonzero(keep)[valid]
                u[selected],v[selected]=affine_to(*affine_from(x[valid],y[valid],placement),frame)
        return affine_from(u,v,space)
    masks=[]
    for (space,index),strokes in groupby(iter_strokes(layer.get('maskStrokes',[])),key=authored):
        source=translated_mask_surface(surface,current,space)
        mask=source.mask(list(strokes))
        if mask is not None and len(mask[0]):
            masks.append((space,index,mask_grid(side,source.window),mask))
    def at(ids):
        values=np.full(len(ids),base,dtype=np.float32)
        gradient=layer.get('maskGradient')
        if gradient:
            space,index=authored(gradient)
            uv=mapping(ids,space,index) if (space,index)!=(current,len(steps)) else None
            weights=np.ones(len(ids),dtype=np.float32)
            if 'clip' in gradient:
                lookup=ids
                if uv is not None:
                    u,v=uv
                    lookup=np.floor((1-v)*side).astype(int)*side+np.floor(u*side).astype(int)
                    inside=(u>=0)&(u<1)&(v>0)&(v<=1)
                weights=surface._selection_weights(lookup,gradient['clip'],gradient).astype(np.float32)
                if uv is not None:
                    weights=np.where(inside,weights,0)
            a,b=(int(color[1:3],16)/255*alpha+base*(1-alpha)
                 for color,alpha in zip(gradient['colors'],gradient['alpha']))
            t=gradient_amount(surface,gradient,ids,uv)
            fill=(1-t)*a+t*b
            values=fill if 'clip' not in gradient else base+(fill-base)*weights
        for space,index,grid,mask in masks:
            if (space,index)==(current,len(steps)):
                keys,alpha,value=mask
                found=np.minimum(np.searchsorted(keys,ids),len(keys)-1)
                keep=keys[found]==ids
                values[keep]=values[keep]*(1-alpha[found[keep]])+value[found[keep]]
            else:
                alpha,value=sparse_uv(mask,grid,*mapping(ids,space,index))
                values=values*(1-alpha)+value
        return values
    if layer.get('maskFeather'):
        ids=np.arange(side*side)
        coverage=np.concatenate([at(span) for span in np.array_split(ids,(ids.size+131071)//131072)])
        blur_gaussian(coverage.reshape(side,side,1),*gaussian_box(layer['maskFeather']*surface.nominal_size/4096))
        at=coverage.__getitem__
    return at if density==1 else lambda ids: 1-density*(1-at(ids))
`;

test('native smooth grid matches the NumPy reference for linked masks and 4K pixels',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import numpy as np
from PIL import Image,ImageDraw
from tests.python_reference.image_documents import ImageSurface,composite_document,image_mask,packed_warp
from tests.warp_reference import smooth_warp_map,smooth_warp_parameters,warped_image_tiles as reference_tiles
from tests.python_reference.paint_kernel import document_mask_kernel,image_warp_tiles_kernel,inverse_grid_kernel

if any(kernel() is None for kernel in
       (inverse_grid_kernel,image_warp_tiles_kernel,document_mask_kernel)):
    print('unbuilt')
    raise SystemExit(0)
${documentMaskReference}
knots=[0.,.167,.333,.666,1.]
points=[[u,v] for v in knots for u in knots]
points[6]=[.27,.319]
points[7]=[.57,.267]
points[13]=[.695,.69]
grid=dict(mode='smooth',u=knots,v=knots,points=points)
coords=np.random.default_rng(1).uniform(-.17,1.17,(40000,2))
expected=smooth_warp_map(grid,True)(coords[:,0],coords[:,1])
u,v,coefficients=smooth_warp_parameters(grid)
native=inverse_grid_kernel()(u,v,coefficients)(coords[:,0],coords[:,1])
for a,b in zip(expected,native):
    np.testing.assert_array_equal(a,b)
packed,(nu,nv)=packed_warp(grid,True)
np.testing.assert_array_equal(packed[:nu+nv],np.r_[u,v])
np.testing.assert_allclose(packed[nu+nv:],coefficients.ravel(),rtol=0,atol=2e-14)
compiled=inverse_grid_kernel()(packed[:nu],packed[nu:nu+nv],packed[nu+nv:].reshape(nv-1,nu-1,4,4,2))
actual=compiled(coords[:,0],coords[:,1])
np.testing.assert_array_equal(actual[2],expected[2])
for a,b in zip(expected[:2],actual[:2]):
    np.testing.assert_allclose(a[expected[2]],b[expected[2]],rtol=0,atol=2e-13)

with TemporaryDirectory() as tmp:
    filename=Path(tmp)/'logo.png'
    original=Image.new('RGBA',(256,176))
    ImageDraw.Draw(original).rounded_rectangle((7,10,246,166),12,fill=(42,118,199,185))
    original.save(filename)
    mask=dict(uv=True,rect=[.421,.47,.52,.53],value=0,opacity=.74)
    # This placement and recorded warp are how a linked document mask retains
    # its authored coordinates after the layer is deformed.
    identity=[1,0,0,1,0,0]
    sx=.24
    sy=.24*176/256
    layer=dict(id='logo',kind='image',opacity=.84,visible=True,blend='normal',asset='logo',
        x=.5,y=.5,scale=sx,rotation=0,stretch=[1,1],warp=grid,maskEnabled=True,maskBase=1,
        maskStrokes=[mask],maskWarpSteps=[{'from':None,'to':grid,'space':identity,
            'placement':[sx,0,0,sy,.5-sx/2,.5-sy/2]}])
    doc=dict(colorSpace='srgb',layers=[layer])
    assets={'logo':str(filename)}
    from tests.blend_reference import composite_tile as reference_blend
    def blend_with(mask_sampler):
        def blend(result,ids,ink,opacity,mode,clipped,tone,space,sample,*,mask,treatment):
            assert treatment is None
            amount=opacity if mask is None else opacity*mask_sampler(ids)[:,None]
            return reference_blend(result,ids,ink,amount,mode,clipped,tone,space,sample)
        return blend
    source_mask=reference_document_mask(layer,ImageSurface(4096,assets))
    with (patch('tests.python_reference.image_documents.warped_layer_tiles',side_effect=reference_tiles),
          patch('tests.python_reference.image_documents.composite_tile',side_effect=blend_with(source_mask))):
        expected=composite_document(doc,assets,4096)
    actual=composite_document(doc,assets,4096)
    assert actual.tobytes()==expected.tobytes(), 'native warp changed linked-mask output'
    assert actual[1950:2220,1700:2450,3].max()>140
    for warp in (grid,dict(grid,points=[[u,v] for v in knots for u in knots])):
        layer['warp']=warp
        layer['maskWarpSteps'][0]['to']=warp
        window=(1780,1920,544)
        with patch('tests.python_reference.image_documents.warped_layer_tiles',side_effect=reference_tiles):
            expected=composite_document(doc,assets,544,window=window)
        actual=composite_document(doc,assets,544,window=window)
        assert actual[:,:,3].min()<actual[:,:,3].max()
        np.testing.assert_array_equal(actual,expected)

    perspective=dict(mode='perspective',points=[[.04,.06],[.92,.015],[.96,.92],[.01,.97]])
    mesh=dict(mode='mesh',points=[[.04,.06],[.48,-.03],[.92,.015],[-.02,.52],[.49,.56],
                                 [1,.52],[.01,.97],[.53,1.04],[.96,.92]])
    layer.update(warp=mesh,maskFeather=6.75,maskDensity=.8,
                 maskTransform=[1.03,.06,-.02,.995,.01,-.009])
    frame=[.99,-.019,.01,1,.014,-.01]
    placement=[sx,.01,-.015,sy,.5-sx/2,.5-sy/2]
    layer['maskWarpSteps']=[{'from':before,'to':after,'space':frame,'placement':placement}
                            for before,after in zip((None,perspective,grid),(perspective,grid,mesh))]
    layer['maskStrokes']=[mask,dict(mask,maskWarpIndex=2,rect=[.54,.49,.58,.58]),
                          dict(mask,maskSpace=frame,maskWarpIndex=3,rect=[.45,.52,.49,.6])]
    layer['maskGradient']=dict(kind='linear',start=[.45,.5],end=[.58,.55],
                               colors=['#000000','#ffffff'],alpha=[.61,.85],maskWarpIndex=1)
    for size,window in ((768,None),(544,(1780,1920,544))):
        surface=ImageSurface(size,assets,window)
        ids=np.arange(size*size)
        queries=np.r_[ids[::-29],ids[::17],ids[55:95][::-1]]
        layer['maskFeather']=0
        expected=reference_document_mask(layer,surface)(queries)
        np.testing.assert_array_equal(image_mask(layer,surface)(queries),expected)
        layer['maskFeather']=6.75
        expected=reference_document_mask(layer,surface)
        np.testing.assert_array_equal(image_mask(layer,surface)(ids),expected(ids))
        with patch('tests.python_reference.image_documents.composite_tile',side_effect=blend_with(expected)):
            reference=composite_document(doc,assets,size,window=window)
        actual=composite_document(doc,assets,size,window=window)
        assert np.count_nonzero(actual[:,:,3])>1000
        np.testing.assert_array_equal(actual,reference)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',env:{...process.env,OPENBLAS_NUM_THREADS:'1'}});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native UV brush paths preserve spacing, pressure, scatter, legacy stamps and clipped coverage',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from collections import OrderedDict
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import numpy as np
from PIL import Image
from tests.python_reference.image_documents import ImageSurface
from tests.python_reference.paint_kernel import brush_coverage_kernel, uv_brush_samples_kernel

if brush_coverage_kernel() is None or uv_brush_samples_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
with TemporaryDirectory() as tmp:
    assets={key:str(Path(tmp)/(key+'.png')) for key in ('tip','texture')}
    rng=np.random.default_rng(1900)
    for key in assets:
        Image.fromarray(rng.integers(0,256,size=(37,53),dtype=np.uint8)).save(assets[key])
    stamps=[[.48,.48,.0],[.485,.49,.13],[.51,.51],[.51,.51],[.52,.5,.31],[.48,.49,.4]]
    common=dict(uv=True,radius=.006,hardness=.42,opacity=.73,flow=.19,spacing=.22,stamps=stamps,breaks=[4],
        clip=[.47,.475,.525,.53],polygon=[[.47,.48],[.515,.475],[.525,.53],[.48,.53]])
    tip=dict(angle=47,roundness=.63,grain=.71,scatter=.4,seed=2819457)
    modes=[None, 'size', 'both']
    tips=[None,tip,{**tip,'tipAsset':'tip'},{**tip,'tipAsset':'tip','textureAsset':'texture'}]
    def surface(size,window,live):
        value=ImageSurface(size,assets,window)
        value.live=live
        value.strokes=OrderedDict()
        value.brush_prefix=None
        return value
    def check(stroke,size,window,live):
        with patch('tests.python_reference.paint_surface.brush_coverage_kernel',return_value=None), patch('tests.python_reference.paint_surface.uv_brush_samples_kernel',return_value=None):
            expected=surface(size,window,live).stroke(stroke)
        actual=surface(size,window,live).stroke(stroke)
        for a,b in zip(actual,expected):
            np.testing.assert_array_equal(a,b)
        return actual

    for size,window,live in [(256,None,False),(512,None,False),(1024,None,False),
                             (256,(1871,1904,256),False),(512,None,True)]:
        for mode in modes:
            for t in tips:
                stroke={**common,'pressureMode':mode}
                if t:
                    stroke['tip']=t
                check(stroke,size,window,live)
                legacy={k:v for k,v in stroke.items() if k not in ('flow','spacing','breaks')}
                check(legacy,size,window,live)

    # The adaptive budget and exact-distance step must retain all segment ends.
    long_path={**common,'stamps':[[.47+(.05 if n%2 else 0),.48+(n%7)*.003,(n%11)/10] for n in range(470)],
               'radius':.04,'spacing':.05,'breaks':[201,400], 'pressureMode':'both',
               'tip':{**tip,'tipAsset':'tip','textureAsset':'texture'}}
    assert len(check(long_path,256,None,False)[0])>0
    x,y=1966.5/4096,2048.5/4096
    axis_steps={**common,'stamps':[[x,y],[x+1/4096,y],[x+2/4096,y],[x+5/4096,y,0],[x+6/4096,y]],
                'radius':.5/4096,'spacing':1,'breaks':[3],'clip':[.46,.47,.54,.53]}
    del axis_steps['polygon']
    assert len(check(axis_steps,4096,None,False)[0])==4

    # Apply soft selection and atlas membership to the same sparse coverage
    # in a full live image and in a cropped final tile with a nonzero origin.
    for live,window,origin,shape in [
        (True,None,(0,0),(67,67)),(False,(1871,1904,67),(12,8),(42,34))]:
        size=67
        source=surface(size,window,live)
        raster,x,y=getattr(source,'uv_window',(size,0,0))
        rect=[(x+9)/raster,1-(y+60)/raster,(x+51)/raster,1-(y+7)/raster]
        bitmap=rng.integers(0,256,(size,size),dtype=np.uint8)
        bitmap[::4]=0
        source.selection_image='soft',bitmap[::-1]
        source.allowed=(rng.random(size*size*2)>.36)[::2]
        stroke={ 'clip':rect, 'coverage':'soft', 'feather':95 }
        weights=rng.random(shape,dtype=np.float32)
        weights[::3,::2]=0
        weights[::5,::3]=np.nan
        with patch('tests.python_reference.paint_surface.uv_brush_samples_kernel',return_value=None):
            expected=source._uv_brush_samples(weights,origin,stroke,.73123)
        actual=source._uv_brush_samples(weights,origin,stroke,.73123)
        assert np.all(source.allowed[actual[0]]) and np.any(actual[1]>0)
        for a,b in zip(actual,expected):
            np.testing.assert_array_equal(a,b)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',env:{...process.env,OPENBLAS_NUM_THREADS:'1'}});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run brush parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('sparse feathered brush masks match the full filter at canvas and preview boundaries',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import ImageSurface, image_mask

identity=[1,0,0,1,0,0]
for size,window in [(256,None),(1024,None),(256,(0,0,256)),(256,(1904,1904,256))]:
    for base,feather in [(0.,1.5),(1.,5.5),(.43,59.75)]:
        if window:
            x,y,side=window
            left,top=x/4096,y/4096
            span=side/4096
        else:
            left,top,span=0,0,1
        x,y=left+.015*span,top+.015*span
        edits=[
            dict(uv=True,radius=.031*span,hardness=.37,opacity=.63,flow=.25,spacing=.21,
                 value=1-base,stamps=[[x,y,.44],[x+.05*span,y+.11*span,.71]]),
            dict(uv=True,rect=[left+.12*span,top+.19*span,left+.205*span,top+.253*span],
                 value=base,opacity=.74),
        ]
        if size==256 and window is None and base==.43:
            edits.append(dict(uv=True,rect=[.97,.97,1.,1.],value=0.,opacity=.5))
        layer=dict(maskBase=base, maskFeather=feather, maskStrokes=edits,maskDensity=.83)
        dense=image_mask({**layer,'maskTransform':identity},ImageSurface(size,window=window))
        sparse=image_mask(layer,ImageSurface(size,window=window))
        ids=np.arange(size*size)
        actual=sparse(ids)
        assert np.any(actual!=np.float32(1-.83*(1-base)))
        np.testing.assert_array_equal(actual,dense(ids))
        # Mask sampling during sparse color compositing may be unordered.
        np.testing.assert_array_equal(sparse(ids[::-53]),dense(ids[::-53]))
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',env:{...process.env,OPENBLAS_NUM_THREADS:'1'}});
});

test('sparse RGBA encoding preserves hidden RGB, faint alpha, rounding and dense tiles',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_color_spaces import encode
from tests.python_reference.image_documents import encode_document_pixels
rng=np.random.default_rng(811)
# Cross a compositor tile boundary. RGB at zero alpha and very faint coverage
# must follow the same straight-alpha convention as a full-frame conversion.
for density in (0.,.001,.1,1.):
    pixels=rng.uniform(-.1,1.2,(262149,4)).astype(np.float32)
    pixels[:,3]=rng.random(len(pixels))
    pixels[rng.random(len(pixels))>=density,3]=0
    pixels[::107,3]=1/510
    pixels[::123,3]=.5
    for linear in (False,True):
        rgb=np.divide(pixels[:,:3],pixels[:,3:],
                      out=np.zeros_like(pixels[:,:3]),where=pixels[:,3:]>0)
        if not linear:
            rgb=encode(rgb)
        expected=np.empty(pixels.shape,dtype=np.uint8)
        expected[:,:3]=np.rint(np.clip(rgb,0,1)*255)
        expected[:,3]=np.rint(np.clip(pixels[:,3],0,1)*255)
        np.testing.assert_array_equal(encode_document_pixels(pixels,'linear' if linear else 'srgb'),expected)
    transparent=pixels.copy()
    transparent[:,3]=0
    assert not encode_document_pixels(transparent,'srgb').any()
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',env:{...process.env,OPENBLAS_NUM_THREADS:'1'}});
});

test('raw image preview keeps row order and buffer ownership through pipe and base64 consumers',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import base64
from io import BytesIO
import gc
from unittest.mock import patch
import numpy as np
from tests.python_reference.paint_worker import live_pixels
from tests.python_reference.image_documents import composite_document

for size in (64,256):
    for linear in (False,True):
        doc=dict(colorSpace='linear' if linear else 'srgb',layers=[
            dict(id='ink',kind='pixel',opacity=.74,blend='normal',visible=True,
                 maskEnabled=True,maskBase=1,maskFeather=5.5,
                 maskStrokes=[dict(uv=True,rect=[0,.10,.2,.30],value=0,opacity=.65)],
                 strokes=[
                     dict(uv=True,rect=[0,.05,.3,.25],color='#e7a93d',opacity=.63,erase=False),
                     dict(uv=True,rect=[.5,.7,1.,1.],color='#3d91e7',opacity=.81,erase=False)])])
        for mask in (None,'ink'):
            cfg=dict(imageDocumentId='design',paint=dict(imageDocuments={'design':doc}),assets={},
                     liveResolution=size,imageInspectMask=mask)
            reference=composite_document(doc,{},size,mask).tobytes()
            raw=live_pixels(cfg)
            gc.collect()
            assert len(raw)==size*size*4
            assert raw.contiguous
            stream=BytesIO()
            assert stream.write(raw)==size*size*4
            assert stream.getvalue()==reference
            assert base64.b64decode(base64.b64encode(raw))==reference

# The view itself keeps the contiguous allocation alive after live_pixels
# releases its local array, including crops with strides on both axes.
source=np.arange(17*21*4,dtype=np.uint8).reshape(17,21,4)
pixels=source[::-1,::2]
expected=pixels.tobytes()
with patch('tests.python_reference.paint_worker.composite_document',return_value=pixels):
    raw=live_pixels(cfg)
del source,pixels
gc.collect()
assert bytes(raw)==expected
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',env:{...process.env,OPENBLAS_NUM_THREADS:'1'}});
});

test('PNG export converts the completed image once while preserving straight alpha and leaving raw numerical maps untouched',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
import numpy as np
from PIL import Image,ImageCms
from tests.python_reference.image_documents import png_bytes
from tests.python_reference.image_color_spaces import profile_bytes
rgba=np.array([[[120,80,20,0],[8,121,239,79],[84,89,94,255]]],dtype=np.uint8)
for source,target in [('acescg','display-p3'),('display-p3','srgb'),('srgb','aces2065-1')]:
    image=Image.open(BytesIO(png_bytes(rgba,source,target)))
    if target=='srgb': assert image.info['srgb']==0 and 'icc_profile' not in image.info
    else: assert image.info['icc_profile']==profile_bytes(target)
    expected=ImageCms.profileToProfile(Image.fromarray(rgba),BytesIO(profile_bytes(source)),BytesIO(profile_bytes(target)),
                                       outputMode='RGBA',renderingIntent=1)
    np.testing.assert_array_equal(np.asarray(image),np.asarray(expected))
    np.testing.assert_array_equal(np.asarray(image)[:,:,3],rgba[:,:,3])
    assert not np.array_equal(np.asarray(image)[:,:,:3],rgba[:,:,:3])
raw=Image.open(BytesIO(png_bytes(rgba,'linear','linear')))
np.testing.assert_array_equal(np.asarray(raw),rgba)
assert raw.info['gamma']==1.0 and 'icc_profile' not in raw.info
`],{cwd:new URL('..',import.meta.url)});
});

test('plain ICC transforms preserve straight alpha and borrowed input through packed and reversed rows',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
import numpy as np
from PIL import Image, ImageCms
from tests.python_reference.image_color_spaces import convert_pixels, profile_bytes

pixels=np.random.default_rng(416).integers(0,256,(47,103,4),np.uint8)
pixels[0,:5,3]=(0,1,127,254,255)
before=pixels.copy()
for source,target in [('display-p3','srgb'),('gray-linear','display-p3'),
                      ('acescg','gray-g22'),('gray-g22','gray-linear')]:
    src,dst=profile_bytes(source),profile_bytes(target)
    for row_view in (pixels[::-1],pixels[:,1:-1:2]):
        im=Image.fromarray(row_view)
        sample=im.getchannel('R') if source.startswith('gray-') else im
        mode='L' if target.startswith('gray-') else 'RGBA'
        reference=ImageCms.profileToProfile(sample,BytesIO(src),BytesIO(dst),outputMode=mode,renderingIntent=1)
        if mode=='L':
            reference=Image.merge('RGBA',(reference,reference,reference,im.getchannel('A')))
        else:
            reference.putalpha(im.getchannel('A'))
        expected=np.asarray(reference)
        result=convert_pixels(row_view,src,dst)
        np.testing.assert_array_equal(result,expected)
        own=row_view.copy()
        assert convert_pixels(own,src,dst,in_place=True) is own
        np.testing.assert_array_equal(own,expected)
    np.testing.assert_array_equal(pixels,before)
    assert convert_pixels(pixels,src,src) is pixels
`],{cwd:new URL('..',import.meta.url)});
});

test('grayscale layers, soft mask, placed P3 and PNG copies keep independent gray and alpha values',{skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
import numpy as np
from PIL import Image,ImageCms
from tests.python_reference.image_color_spaces import profile_bytes,profiled_copy
from tests.document_image_reference import image_input
from tests.python_reference.image_documents import composite_document,png_bytes
photo=Image.new('RGBA',(1,1),(219,45,72,79))
photo.info['icc_profile']=profile_bytes('display-p3')
for space,gamma in [('gray-g22',2.2),('gray-linear',1.)]:
    source=profile_bytes(space)
    expected=ImageCms.profileToProfile(photo.convert('RGB'),BytesIO(photo.info['icc_profile']),BytesIO(source),
                                      outputMode='L',renderingIntent=1).getpixel((0,0))
    placed,encoding=image_input(photo,space)
    assert encoding==space and placed[0,0].tolist()==[expected]*3+[79]
    stroke=dict(uv=True,rect=[0.,0.,1.,1.],opacity=1.,color='#ff0000',erase=False)
    layer=dict(id='red',kind='pixel',visible=True,opacity=.5,blend='normal',strokes=[stroke],
               maskEnabled=True,maskBase=1,maskStrokes=[dict(uv=True,rect=[0.,0.,1.,1.],value=0.,opacity=.5)])
    doc=dict(colorSpace=space,layers=[layer])
    pixels=composite_document(doc,{},8)
    gray=round(255*.2126**(1/gamma))
    assert pixels[4,4].tolist()==[gray]*3+[64],pixels[4,4]
    assert composite_document(doc,{},8,'red')[4,4].tolist()==[128]*3+[255]
    output=Image.open(BytesIO(png_bytes(pixels,space)))
    assert output.mode=='LA' and output.getpixel((4,4))==(gray,64)
    display=ImageCms.profileToProfile(output.getchannel('L'),BytesIO(source),BytesIO(profile_bytes('srgb')),outputMode='RGB',renderingIntent=1)
    for content in [png_bytes(pixels,space,'srgb'),profiled_copy(pixels,space,profile_bytes('srgb'),'RGB','relative')]:
        result=Image.open(BytesIO(content))
        assert result.getpixel((4,4))==display.getpixel((4,4))+(64,)
`],{cwd:new URL('..',import.meta.url)});
});

test('D50 Lab input and readout agree with LittleCMS across the drawing profiles',()=>{
  const reference=JSON.parse(execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
from PIL import Image,ImageCms
from tests.python_reference.image_color_spaces import PROFILE_FILES,GRAY_SPACES,profile_bytes
import json
rows=[]
for space in PROFILE_FILES.keys()-GRAY_SPACES:
    profile=ImageCms.ImageCmsProfile(BytesIO(profile_bytes(space)))
    lab=ImageCms.createProfile('LAB')
    # Keep the reference samples inside the 8-bit Lab representation.
    rgb=(73,162,114)
    sample=ImageCms.profileToProfile(Image.new('RGB',(1,1),rgb),profile,lab,outputMode='LAB',renderingIntent=1).getpixel((0,0))
    coords=(140,131,121)
    converted=ImageCms.profileToProfile(Image.new('LAB',(1,1),coords),lab,profile,outputMode='RGB',renderingIntent=1).getpixel((0,0))
    rows.append([space,sample,converted])
print(json.dumps(rows))`],{cwd:new URL('..',import.meta.url)}));
  for(const [space,referenceLab,referenceRGB] of reference){
    const lab=workingHexToLab('#49a272',space);
    const encoded=[lab[0]*255/100,lab[1]+128,lab[2]+128];
    encoded.forEach((n,i)=>assert.ok(Math.abs(n-referenceLab[i])<=1,space+' Lab '+encoded+' vs '+referenceLab));
    assert.deepEqual(labToWorkingHex(lab,space),{hex:'#49a272',clipped:false});
    const {hex,clipped}=labToWorkingHex([140*100/255,3,-7],space);
    assert.equal(clipped,false);
    Buffer.from(hex.slice(1),'hex').forEach((n,i)=>assert.ok(Math.abs(n-referenceRGB[i])<=1,space+' RGB '+hex+' vs '+referenceRGB));
  }
  assert.equal(labToWorkingHex([50,127,-128],'srgb').clipped,true);
});

test('D50 TIFF encodes signed Lab components and composites fractional coverage on linear-light white',{skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+`
from io import BytesIO
from pathlib import Path
import numpy as np, tempfile
from PIL import Image,ImageCms,TiffImagePlugin
from tests.python_reference.image_color_spaces import profiled_copy,profile_bytes
icc=Path('public/color-profiles/Lab-D50.icc').read_bytes()
raw=np.array([[[27,60,225,0],[202,40,99,128],[54,160,89,255]]],dtype=np.uint8)
im=Image.open(BytesIO(profiled_copy(raw,'linear-srgb',icc,'LAB','relative')))
matte=Image.new('RGB',(3,1));matte.putdata([(255,255,255),(228,147,177),(54,160,89)])
reference=ImageCms.profileToProfile(matte,BytesIO(profile_bytes('linear-srgb')),ImageCms.createProfile('LAB'),outputMode='LAB',renderingIntent=1)
assert im.tag_v2[262]==8 and im.info['icc_profile']==icc and im.tobytes()==reference.tobytes()
with tempfile.TemporaryDirectory() as folder:
    path=Path(folder)/'swatch.tif';out=Path(folder)/'placed.png'
    # A photometric CIELAB TIFF with no explicit white point uses D50.
    unt=Image.frombytes('LAB',im.size,im.tobytes());unt.save(path,format='TIFF')
    item=dict(source=str(path),name=path.name,destination=str(out),workingSpace='gray-g22')
    native_photo(item)
    target=profile_bytes('gray-g22')
    placed=Image.open(out)
    expected=ImageCms.profileToProfile(im,BytesIO(icc),BytesIO(target),outputMode='L',renderingIntent=1)
    assert placed.mode=='L' and placed.info['icc_profile']==target and placed.tobytes()==expected.tobytes()
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('packaged ACES colorants implement the published AP0 to AP1 matrix',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from io import BytesIO
from PIL import ImageCms
from tests.python_reference.image_color_spaces import profile_bytes
def colorants(space):
    p=ImageCms.ImageCmsProfile(BytesIO(profile_bytes(space))).profile
    return np.array([p.red_colorant[0],p.green_colorant[0],p.blue_colorant[0]]).T
# ACEScg specification TRA_1. ICC XYZ tags are signed 16.16 numbers.
actual=np.linalg.solve(colorants('acescg'),colorants('aces2065-1'))
expected=[[1.4514393161,-.2365107469,-.2149285693],[-.0765537734,1.1762296998,-.0996759264],
          [.0083161484,-.0060324498,.9977163014]]
np.testing.assert_allclose(actual,expected,rtol=0,atol=2e-5)
`],{cwd:new URL('..',import.meta.url)});
});

test('native float transfer preserves authored profile toes, grayscale and extended values',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
import numpy as np
import platform,sys
from tests.python_reference.image_color_spaces import PROFILE_FILES, decode, encode
from tests.color_transfer_reference import LINEAR_RGB, VIDEO_TRC, reference_decode, reference_encode
from tests.python_reference.paint_kernel import transfer_rgb_kernel
if transfer_rgb_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(662)
pixels=rng.random((32768,3),dtype=np.float32)*1.3-.07
cutoffs=np.array([0,.0031308,.04045,(6/29)**3,.08,.018,.081,1/512,1/32,1],np.float32)
pixels[:len(cutoffs)]=np.column_stack((np.nextafter(cutoffs,-1),cutoffs,np.nextafter(cutoffs,2)))
pixels[16:20]=[[-1,-2,-3],[1.24,1.5,2.1],[0,0,0],[1,1,1]]
srgb=np.arange(256,dtype=np.float32)/255
strict = sys.platform=='darwin' and platform.machine()=='arm64'
strided=pixels[5000:3:-7,::-1]
assert decode(strided,'linear-srgb') is strided
assert encode(srgb,'gray-linear') is srgb
with np.errstate(invalid='ignore'):
    for space in (*PROFILE_FILES,'linear'):
        for data in (pixels,pixels[5000:3:-7,::-1],srgb,srgb[:,None]):
            for run,reference,name in [(encode,reference_encode,'encode'),(decode,reference_decode,'decode')]:
                expected=reference(data,space)
                got=run(data,space)
                if strict or space in LINEAR_RGB:
                    np.testing.assert_array_equal(got,expected,err_msg=(space,name))
                else:
                    np.testing.assert_allclose(got,expected,rtol=4*np.finfo(np.float32).eps,
                                               atol=4*np.finfo(np.float32).eps,err_msg=(space,name))
    small=pixels[:11].astype(np.float64)
    # Scalar power avoids the CPU-dependent rounding of NumPy's vector pow.
    a,b=VIDEO_TRC['rec2020']
    expected=np.array([v*4.5 if v<.018 else (v**.45-b)/a for v in small.flat]).reshape(small.shape)
    actual=encode(small,'rec2020')
    np.testing.assert_array_equal(actual,expected)
    for scale in (255,65535):
        np.testing.assert_array_equal(np.rint(np.clip(actual,0,1)*scale),
                                      np.rint(np.clip(reference_encode(small,'rec2020'),0,1)*scale))
    # Keep both sides of each toe at f64 precision, and test the signed
    # strides used by flipped layers and the scalar color path.
    toes=np.array([.0031308,.04045,(6/29)**3,.08,.018,.081,1/512,1/32])
    wide=pixels.astype(np.float64)
    wide[:len(toes)]=np.column_stack((np.nextafter(toes,-1),toes,np.nextafter(toes,2)))
    for space in (*PROFILE_FILES,'linear'):
        for data in (wide,wide[5000:3:-7,::-1],srgb.astype(np.float64),np.float64(.53)):
            for run,reference in ((encode,reference_encode),(decode,reference_decode)):
                expected=reference(data,space)
                actual=run(data,space)
                assert actual.dtype==np.float64
                # Transcendentals use the platform libm. The byte result
                # has to match even when pow or cbrt differs by a few ULP.
                np.testing.assert_allclose(actual,expected,atol=8*np.finfo(np.float64).eps,
                                           rtol=8*np.finfo(np.float64).eps,err_msg=space)
                np.testing.assert_array_equal(np.rint(np.clip(actual,0,1)*255),
                                              np.rint(np.clip(expected,0,1)*255),err_msg=space)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare working-space transfer curves');
  else assert.equal(outcome.trim(),'native');
});

test('working RGB preserves native samples and alpha while the canvas matches the embedded PNG profile',()=>{
  const samples=JSON.parse(execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from PIL import Image, ImageCms
import json, numpy as np
from tests.python_reference.image_documents import composite_document, png_bytes, read_placed_image
from tests.python_reference.image_color_spaces import decode,profile_bytes
rows=[]
for space in ('display-p3','adobe-rgb','prophoto-rgb','rec709','rec2020','rec2020-g24','dci-p3','acescg','aces2065-1','linear-srgb','linear-p3','linear-rec2020','linear-adobe-rgb','linear-prophoto-rgb','rec709-g24','eci-rgb-v2'):
    # Midtones, near-black transfer curves and out-of-sRGB primaries.
    pixels=np.array([[[68,119,170,161],[4,12,3,39],[145,50,99,255],[0,250,32,128],[253,226,241,192]]],np.uint8)
    data=png_bytes(pixels,space)
    with Image.open(BytesIO(data)) as im:
        assert np.array_equal(np.asarray(im),pixels)
        proof=ImageCms.profileToProfile(im,ImageCms.ImageCmsProfile(BytesIO(im.info['icc_profile'])),
            ImageCms.createProfile('sRGB'),outputMode='RGBA',renderingIntent=1)
        expected=np.asarray(proof)
        wide=np.asarray(ImageCms.profileToProfile(im,ImageCms.ImageCmsProfile(BytesIO(im.info['icc_profile'])),
            ImageCms.ImageCmsProfile(BytesIO(profile_bytes('display-p3'))),outputMode='RGBA',renderingIntent=1))
    # Place the tagged export in an sRGB document, including fractional alpha.
    with TemporaryDirectory() as temporary:
        file=Path(temporary)/'working.png'
        file.write_bytes(data)
        actual=read_placed_image(file,'srgb')
    normalized=expected.astype(np.float32)/255
    np.testing.assert_allclose(actual[:,:,:3],decode(normalized[:,:,:3])*normalized[:,:,3:],atol=.005)
    np.testing.assert_array_equal(actual[:,:,3],normalized[:,:,3])
    stroke=lambda color: dict(uv=True,rect=[0,0,1,1],color=color,opacity=1,erase=False)
    def layer(key,color,opacity):
        return dict(id=key,kind='pixel',visible=True,opacity=opacity,blend='normal',maskEnabled=False,strokes=[stroke(color)])
    doc=dict(colorSpace=space,layers=[layer('base','#000000',1),layer('light','#ffffff',.5)])
    # Half-light encoded in each document's working space.
    middle={'display-p3':188,'adobe-rgb':186,'prophoto-rgb':174,'rec709':180,'rec2020':180,
            'rec2020-g24':191,'dci-p3':195,'acescg':128,'aces2065-1':128,'linear-srgb':128,'linear-p3':128,'linear-rec2020':128,'linear-adobe-rgb':128,'linear-prophoto-rgb':128,'rec709-g24':191,'eci-rgb-v2':194}[space]
    assert list(composite_document(doc,{},16)[8,8])==[middle,middle,middle,255]
    rows.append([space,pixels.flatten().tolist(),expected.flatten().tolist(),wide.flatten().tolist()])
print(json.dumps(rows))
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}));
  for(const [space,source,expected,wide] of samples){
    const display=new Uint8ClampedArray(source.length);
    for(const [target,reference] of [['srgb',expected],['display-p3',wide]]){
      writeDisplayRGB(display,source,space,false,target);
      for(let i=0;i<display.length;i++)
        assert.ok(Math.abs(display[i]-reference[i])<=(i%4===3?0:1),space+' to '+target+' '+i+' '+display[i]+' vs '+reference[i]);
    }
  }
});

test('sRGB proof warning marks wide-gamut visible colors and preserves neutral, hidden RGB and soft alpha',()=>{
  const source=Uint8Array.of(0,255,0,77, 255,255,255,255, 72,72,72,128, 0,255,0,0);
  const display=new Uint8ClampedArray(source.length),warning=display.slice();
  writeDisplayRGB(display,source,'display-p3');
  writeDisplayRGB(warning,source,'display-p3',true);
  assert.deepEqual([...warning.slice(0,4)],[255,173,54,77]);
  assert.deepEqual(warning.slice(4),display.slice(4));
  for(const space of ['linear','srgb','linear-srgb','rec709']){
    writeDisplayRGB(display,source,space);
    writeDisplayRGB(warning,source,space,true);
    assert.deepEqual(warning,display);
  }
});

test('a small off-center document thumbnail preserves opaque details and its soft mask at either canvas edge',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import framed_composite
for x,y in [(13,4065),(4043,0)]:
    rect=lambda left,top,right,bottom:[(x+left)/4096,(y+top)/4096,(x+right)/4096,(y+bottom)/4096]
    layer=dict(id='badge',kind='pixel',opacity=1,visible=True,blend='normal',
               strokes=[dict(uv=True,rect=rect(0,0,53,31),color='#00ff00',opacity=1,erase=False)],
               maskEnabled=True,maskBase=1,maskStrokes=[dict(uv=True,rect=rect(1,0,3,31),value=0,opacity=.5)])
    doc=dict(width=53,height=31,frame=[x,y,53,31],colorSpace='display-p3',layers=[layer])
    image=framed_composite(doc,{},[53,31])
    assert image.shape==(31,53,4)
    assert image[20,1].tolist()==[0,255,0,128] and image[20,3].tolist()==[0,255,0,255]
    mask=framed_composite(doc,{},[53,31],'badge')
    np.testing.assert_array_equal(image[:,:,3],mask[:,:,0])
    assert np.all(mask[:,:,3]==255)
`],{cwd:new URL('..',import.meta.url)});
});

const cmykProfile=process.env.ARACHNE_TEST_CMYK_PROFILE||'/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc';
test('placing TIFF artwork respects its gray sample range, transparency and embedded working profile',{skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+`import tempfile
from pathlib import Path
from PIL import Image
import numpy as np
from tests.python_reference.image_color_spaces import profile_bytes
with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'原稿.tif'; dest=source.with_suffix('.png')
    args=dict(name=source.name,source=source,destination=dest,workingSpace='display-p3')
    for order in ('<','>'):
        Image.fromarray(np.array([[0,256,16384,32768,49152,65535]],dtype=order+'u2')).save(source)
        native_photo(args)
        with Image.open(dest) as im:
            assert list(im.getdata())==[0,1,64,128,191,255]
    photo=Image.new('RGBA',(7,3),(238,0,88,97));p3=profile_bytes('display-p3')
    photo.save(source,icc_profile=p3,compression='tiff_deflate');native_photo(args)
    with Image.open(dest) as im:
        assert im.mode=='RGBA' and im.info['icc_profile']==p3 and im.tobytes()==photo.tobytes()
    # The old importer keeps stored 16-bit samples even with WhiteIsZero.
    Image.fromarray(np.array([[0,257,65535]],dtype=np.uint16)).save(source,tiffinfo={262:0})
    native_photo(args)
    with Image.open(dest) as im:
        assert list(im.getdata())==[0,1,255]
    palette=Image.new('P',(7,3));palette.putpalette([12,70,83,255,5,96]+[0]*762)
    palette.putdata([i%2 for i in range(21)])
    palette.save(source,compression='packbits',tiffinfo={274:6})
    native_photo(args)
    with Image.open(dest) as im:
        assert im.size==(3,7) and im.tobytes()==palette.convert('RGB').transpose(Image.Transpose.ROTATE_270).tobytes()
    fax=Image.new('1',(23,5));fax.putdata([(i%3)==0 for i in range(115)])
    for codec in ('tiff_ccitt','group3','group4'):
        fax.save(source,compression=codec)
        native_photo(args)
        with Image.open(dest) as im:
            assert im.tobytes()==fax.convert('RGB').tobytes()
    photo.save(source,save_all=True,append_images=[photo])
    try: native_photo(args)
    except ValueError as e: assert '单帧' in str(e)
    else: raise AssertionError('multipage TIFF dropped a page')
    Image.new('CMYK',(1,1)).save(source)
    try: native_photo(args)
    except ValueError as e: assert '缺少 ICC' in str(e)
    else: raise AssertionError('untagged ink silently assigned a printing condition')
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

const nativeTiffFixture = `
import itertools, tempfile
from PIL import Image, TiffImagePlugin
from tests.python_reference.image_color_spaces import profile_bytes

def write_tiff(path, tags, blocks, tiled=False, big_endian=False, codec=34925):
    header=bytes.fromhex('4d4d002a00000008' if big_endian else '49492a0008000000')
    directory=TiffImagePlugin.ImageFileDirectory_v2(header)
    offsets=tuple(itertools.accumulate(map(len,blocks[:-1]),initial=0))
    for tag,value in {259:codec,**tags}.items(): directory[tag]=value
    directory[325 if tiled else 279]=tuple(map(len,blocks))
    directory[324 if tiled else 273]=offsets
    if tiled:
        start=len(header)+len(directory.tobytes(len(header)))
        directory[324]=tuple(start+offset for offset in offsets)
    path.write_bytes(header+directory.tobytes(len(header))+b''.join(blocks))

`;

test('old-style JPEG TIFF keeps the scan, ICC, orientation and strip boundaries in the native importer',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+nativeTiffFixture+`
from io import BytesIO
import numpy as np

def jpeg(image):
    buf=BytesIO()
    image.save(buf,format='JPEG',subsampling=1,quality=90)
    data=buf.getvalue()
    segments={}
    pos=2
    while data[pos+1]!=0xda:
        end=pos+2+int.from_bytes(data[pos+2:pos+4],'big')
        segments.setdefault(data[pos+1],[]).append(data[pos+4:end])
        pos=end
    return data,segments,pos

def check(expected):
    for options in ({},{'openWorkingSpace':'auto','documentInfo':info}):
        native_photo(dict(args,**options))
        with Image.open(dest) as image:
            assert image.size==expected.size and image.info['icc_profile']==p3
            assert np.max(np.abs(np.asarray(image.convert('RGB'),dtype=np.int16)-
                                 np.asarray(expected,dtype=np.int16)))<=4
        if options:
            assert json.loads(info.read_text())['colorSpace']=='display-p3'

with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'旧 JPEG 素材.tiff'
    dest=source.with_suffix('.png')
    info=source.with_suffix('.info')
    p3=profile_bytes('display-p3')
    args=dict(name=source.name,source=source,destination=dest,workingSpace='display-p3')
    image=Image.frombytes('RGB',(32,24),bytes(c for y in range(24) for x in range(32)
         for c in (24+5*x+y,80+3*y,192-4*x+y)))
    tags={256:32,257:24,258:(8,8,8),262:6,274:6,277:3,512:1,530:(2,1),34675:p3}
    # A whole JPEG scan can be present in the first OJPEG strip.
    normal,segments,start=jpeg(image)
    expected=Image.open(BytesIO(normal)).transpose(Image.Transpose.ROTATE_270)
    write_tiff(source,tags,[normal],codec=6)
    check(expected)

    # Studio-range chroma is part of the TIFF interpretation, not the JPEG.
    neutral=Image.new('RGB',(32,24),(16,16,16))
    neutral.paste((235,235,235),(16,0,32,24))
    write_tiff(source,{**tags,532:(16,235,128,240,128,240)},[jpeg(neutral)[0]],codec=6)
    native_photo(args)
    with Image.open(dest) as actual:
        assert actual.getpixel((4,2))==(0,0,0) and actual.getpixel((4,24))==(255,255,255)

    # A bare stream uses three out-of-line tables, with separate addresses
    # for chroma tables even when their values are duplicated.
    entropy_start=start+2+int.from_bytes(normal[start+2:start+4],'big')
    raw=normal[entropy_start:-2]
    table_values={
        519:[entry[1:] for entry in segments[0xdb]],
        520:[entry[1:] for entry in segments[0xc4] if entry[0]>>4==0],
        521:[entry[1:] for entry in segments[0xc4] if entry[0]>>4==1],
    }
    write_tiff(source,{**tags,**{code:(0,0,0) for code in table_values}},[raw],codec=6)
    offset=source.stat().st_size
    extra={}
    tables=bytearray()
    for code,values in table_values.items():
        offsets=[]
        for values in [*values,values[-1]]:
            offsets.append(offset+len(tables));tables.extend(values)
        extra[code]=tuple(offsets)
    write_tiff(source,{**tags,**extra},[raw],codec=6)
    with source.open('ab') as out: out.write(tables)
    check(expected)
    with source.open('r+b') as out:out.truncate(source.stat().st_size-1)
    try: native_photo(args)
    except ValueError as error: assert '无法读取贴图' in str(error)
    else: raise AssertionError('incomplete legacy JPEG table accepted')

    # Old writers emitted one JPEG header and separately coded each strip.
    strips=[jpeg(image.crop((0,top,32,top+8))) for top in range(0,24,8)]
    first=bytearray(strips[0][0])
    sof=first.index(b'\\xff\\xc0')
    first[sof+5:sof+7]=(24).to_bytes(2,'big')
    blocks=[first[:-2]]
    expected=Image.new('RGB',image.size)
    for row,(data,_,scan) in enumerate(strips):
        expected.paste(Image.open(BytesIO(data)),(0,row*8))
        if row: blocks.append(data[scan+2+int.from_bytes(data[scan+2:scan+4],'big'):-2])
    write_tiff(source,{**tags,278:8},blocks,codec=6)
    check(expected.transpose(Image.Transpose.ROTATE_270))
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('native TIFF preserves 12-bit grayscale samples in odd rows and cropped edge tiles',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+nativeTiffFixture+`
import numpy as np
import zlib, lzma
from PIL import ImageOps

def pack(values):
    rows=[]
    for row in values:
        data=bytearray()
        for i in range(0,len(row)-1,2):
            a,b=map(int,row[i:i+2])
            data.extend((a>>4,(a&15)<<4 | b>>8,b&255))
        if len(row)%2:
            a=int(row[-1])
            data.extend((a>>4,(a&15)<<4 | 0xf))
        rows.append(data)
    return b''.join(rows)

width,height=19,21
y,x=np.indices((height,width),dtype=np.uint16)
pixels=(y*919+x*311)%4096
target=Image.fromarray(((pixels+128)//257).astype(np.uint8)).transpose(Image.Transpose.ROTATE_270)
profile=profile_bytes('gray-g22')
with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'12 位灰度.tif'
    dest=source.with_suffix('.png');info=source.with_suffix('.color.json')
    args=dict(name=source.name,source=source,destination=dest,workingSpace='gray-g22')
    tags={256:width,257:height,258:12,262:1,274:6,277:1,34675:profile}
    strips=[pack(pixels[top:top+6]) for top in range(0,height,6)]
    write_tiff(source,{**tags,278:6},strips,codec=1)
    with Image.open(source) as legacy:
        assert np.array_equal(np.asarray(ImageOps.exif_transpose(legacy)),np.rot90(pixels,k=3))
    tiles=[]
    for top in (0,16):
        for left in (0,16):
            sample=pixels[top:top+16,left:left+16]
            tile=np.full((16,16),4095,dtype=np.uint16)
            tile[:sample.shape[0],:sample.shape[1]]=sample
            tiles.append(pack(tile))
    for code,encode,tiled,order in ((1,bytes,False,1),(1,bytes,False,2),(8,zlib.compress,True,1),
                                      (34925,lzma.compress,False,2)):
        blocks=list(map(encode,tiles if tiled else strips))
        if order==2:
            reversed_bits=bytes(int(f'{i:08b}'[::-1],2) for i in range(256))
            blocks=[block.translate(reversed_bits) for block in blocks]
        layout={322:16,323:16} if tiled else {278:6}
        write_tiff(source,{**tags,**layout,266:order},blocks,tiled=tiled,big_endian=tiled,codec=code)
        for opts in ({},{'openWorkingSpace':'auto','documentInfo':info}):
            native_photo(dict(args,**opts))
            with Image.open(dest) as result:
                assert result.size==(height,width) and result.info['icc_profile']==profile
                assert result.convert('L').tobytes()==target.tobytes(), (code,tiled,order)
                assert result.convert('RGBA').getchannel('A').getextrema()==(255,255)
            if opts:
                assert json.loads(info.read_bytes())['colorSpace']=='gray-g22'
    write_tiff(source,{**tags,278:6},strips[:-1]+[strips[-1][:-1]],codec=1)
    try: native_photo(args)
    except ValueError as error: assert '无法读取贴图' in str(error)
    else: raise AssertionError('incomplete 12-bit scanline accepted')
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('native TIFF opens and places NeXT and ThunderScan grayscale artwork',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+nativeTiffFixture+`
icc=profile_bytes('gray-g22')
next_rows=[
    bytes([0,0x1b,0xe4,0x80]),               # Literal row.
    bytes([0x40,0,1,0,1,0x6c]),              # Literal span, with white around it.
    bytes([3,0x83,0x43]),                    # Runs of three values.
]
next_pixels=[
    [0,1,2,3,3,2,1,0,2],
    [3,3,3,3,1,2,3,0,3],
    [0,0,0,2,2,2,1,1,1],
]
thunder_rows=[
    bytes([0xc5,2,0x5b,0x97,0xcf,3]),       # Literal, repeat, 2- and 3-bit deltas.
    bytes([11]),                            # Each row starts with the previous value reset.
    bytes([0xc0,0x7a,0xaa,0xcf,6]),          # Negative deltas, skip codes and wrapping.
]
thunder_pixels=[
    [5,5,5,6,5,7,6,15,15,15,15],
    [0]*11,
    [0,15,12,14,15,15,15,15,15,15,15],
]
with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'旧灰度 素材.tiff'
    dest=source.with_suffix('.png')
    args=dict(name=source.name,source=source,destination=dest,workingSpace='gray-g22')
    reverse=bytes(int(f'{v:08b}'[::-1],2) for v in range(256))
    for codec,bits,rows,pixels in [(32766,2,next_rows,next_pixels),(32809,4,thunder_rows,thunder_pixels)]:
        width=len(pixels[0])
        for little in (True,False):
            tags={256:width,257:3,258:bits,262:int(little),266:1 if little else 2,274:6,
                  278:2,34675:icc}
            blocks=[rows[0]+rows[1],rows[2]]
            if not little:
                blocks=[block.translate(reverse) for block in blocks]
            write_tiff(source,tags,blocks,big_endian=not little,codec=codec)
            scale=255//((1<<bits)-1)
            raw=Image.frombytes('L',(width,3),bytes((v if little else (1<<bits)-1-v)*scale for row in pixels for v in row))
            expected=raw.transpose(Image.Transpose.ROTATE_270)
            native_photo(args)
            with Image.open(dest) as im:
                assert im.mode=='L' and im.size==(3,width) and im.info['icc_profile']==icc
                assert im.tobytes()==expected.tobytes()
            info=dest.with_suffix('.info.json')
            native_photo(dict(args,openWorkingSpace='auto',documentInfo=info))
            assert json.loads(info.read_text('utf8'))['colorSpace']=='gray-g22'
            with Image.open(dest) as im:
                assert im.size==(3,width) and im.info['icc_profile']==icc
                assert im.convert('L').tobytes()==expected.tobytes()

        # Truncation must fail before writing any PNG.
        tags={256:width,257:3,258:bits,262:1,278:2}
        out_of_bounds=bytes([0x40,0,3,0,1,0x80]) if codec==32766 else bytes([width+1])
        for bad in (rows[2][:-1],out_of_bounds):
            write_tiff(source,tags,[rows[0]+rows[1],bad],codec=codec)
            try: native_photo(args)
            except ValueError as error: assert '无法读取贴图' in str(error)
            else: raise AssertionError('TIFF with an invalid final scanline was accepted')
            assert not dest.exists()

    # NeXT also uses tiles, including a partial tile at the right and bottom.
    tile_rows=[bytes([(value<<6)|16])*16 for value in range(4)]
    write_tiff(source,{256:19,257:21,258:2,262:1,322:16,323:16},
               tile_rows,tiled=True,codec=32766)
    native_photo(args)
    with Image.open(dest) as im:
        assert im.mode=='L' and im.size==(19,21)
        assert im.getpixel((0,0))==0 and im.getpixel((18,0))==85
        assert im.getpixel((0,20))==170 and im.getpixel((18,20))==255
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('native word-aligned CCITT TIFF preserves scanlines, inversion, orientation and edge tiles',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+nativeTiffFixture+`
import io

def word_row(row, reverse):
    image=Image.frombytes('L',(len(row),1),row).convert('1')
    stream=io.BytesIO()
    image.save(stream,format='TIFF',compression='tiff_ccitt',tiffinfo={262:1})
    stream.seek(0)
    with Image.open(stream) as encoded:
        offset,count=(encoded.tag_v2[tag][0] for tag in (273,279))
    data=stream.getvalue()[offset:offset+count]
    if reverse:
        data=bytes(int(f'{byte:08b}'[::-1],2) for byte in data)
    return data+b'\\0'*(len(data)%2)

with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'旧扫描稿.tiff'; dest=source.with_suffix('.png')
    info=dest.with_suffix('.info.json')
    width,height=81,19
    pixels=Image.frombytes('L',(width,height),bytes(
        255*((3*x+5*y)%11<5) for y in range(height) for x in range(width)))
    # A solid row exercises makeup codes followed by a terminating run.
    pixels.paste(255,(0,1,width,2))
    for tiled,big_endian in [(False,False),(False,True),(True,False),(True,True)]:
        chunks=[]
        for y in range(0,height,16 if tiled else 7):
            for x in range(0,width,16 if tiled else width):
                area=pixels.crop((x,y,x+16,y+16) if tiled else (0,y,width,min(y+7,height)))
                data=area.tobytes()
                chunks.append(b''.join(word_row(data[i:i+area.width],big_endian)
                    for i in range(0,len(data),area.width)))
        layout={322:16,323:16} if tiled else {278:7}
        tags={256:width,257:height,258:1,262:int(not big_endian),266:1+int(big_endian),274:6,**layout}
        write_tiff(source,tags,chunks,tiled=tiled,big_endian=big_endian,codec=32771)
        expected=pixels.transpose(Image.Transpose.ROTATE_270)
        if big_endian: expected=expected.point(lambda value:255-value)
        args=dict(name=source.name,source=source,destination=dest,workingSpace='srgb')
        for config in (args,dict(args,openWorkingSpace='auto',documentInfo=info)):
            native_photo(config)
            with Image.open(dest) as output:
                assert output.size==expected.size and output.convert('L').tobytes()==expected.tobytes()
        write_tiff(source,tags,chunks[:-1]+[chunks[-1][:1]],tiled=tiled,big_endian=big_endian,codec=32771)
        try: native_photo(args)
        except ValueError as error: assert '无法读取贴图' in str(error)
        else: raise AssertionError('accepted a truncated fax chunk')
        assert not dest.exists()
    write_tiff(source,{256:width,257:1,258:1,262:1,278:1},[b'\\0'],codec=65000)
    try: native_photo(args)
    except ValueError as error: assert '转存为常规 TIFF 或 PNG' in str(error) and source.name in str(error)
    else: raise AssertionError('an unsupported TIFF codec did not report its file')
    assert not dest.exists()
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('native LZMA TIFF preserves predicted 16-bit strips, oriented planar RGBA tiles and their ICC profile',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+nativeTiffFixture+`
import lzma
import numpy as np

with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'素材.tiff'; dest=source.with_suffix('.png')
    p3=profile_bytes('display-p3')
    args=dict(name=source.name,source=source,destination=dest,workingSpace='display-p3')
    gray=np.array([[0,256,16384,32768], [65535,49152,256,0], [512,16384,65535,42]],dtype='>u2')
    encoded=gray.copy()
    encoded[:,1:]-=gray[:,:-1]
    bit_reverse=bytes(int(f'{b:08b}'[::-1],2) for b in range(256))
    strips=[lzma.compress(rows.tobytes()).translate(bit_reverse) for rows in (encoded[:2],encoded[2:])]
    tags={256:4,257:3,258:16,262:1,266:2,278:2,317:2}
    write_tiff(source,tags,strips,big_endian=True)
    native_photo(args)
    with Image.open(dest) as im:
        assert im.mode=='L' and im.size==(4,3)
        assert im.tobytes()==((gray.astype('uint32')+128)//257).astype('uint8').tobytes()

    rgba=np.random.default_rng(65).integers(1,256,(19,21,4),dtype='uint8')
    padded=np.pad(rgba,((0,13),(0,11),(0,0)))
    tiles=[lzma.compress(padded[y:y+16,x:x+16,c].tobytes()) for c in range(4)
           for y in (0,16) for x in (0,16)]
    tags={256:21,257:19,258:(8,)*4,262:2,274:6,277:4,284:2,322:16,323:16,
          338:2,34675:p3}
    write_tiff(source,tags,tiles,tiled=True)
    native_photo(args)
    with Image.open(dest) as im:
        expected=Image.fromarray(rgba).transpose(Image.Transpose.ROTATE_270)
        assert im.mode=='RGBA' and im.size==expected.size
        assert im.info['icc_profile']==p3 and im.tobytes()==expected.tobytes()
    for bad in (tiles[-1][:-1],lzma.compress(bytes(255)),lzma.compress(bytes(257))):
        write_tiff(source,tags,tiles[:-1]+[bad],tiled=True)
        try: native_photo(args)
        except ValueError as error: assert '无法读取贴图' in str(error)
        else: raise AssertionError('invalid LZMA tile accepted')
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('native TIFF decodes Zstandard checksummed strips and WebP RGBA strips with an opaque RGB chunk',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  const rgbRow=Buffer.from(Array.from({length:60},(_,i)=>[21,44,58,52,66,190][i%6]));
  const redRow=Buffer.from(Array.from({length:60},(_,i)=>[226,1,22,82,60,242][i%6]));
  const frame=(row,rows,contentSize)=>zstdCompressSync(Buffer.concat(Array(rows).fill(row)),{
    params:{[zlibConstants.ZSTD_c_checksumFlag]:1,[zlibConstants.ZSTD_c_contentSizeFlag]:contentSize}
  }).toString('base64');
  const frames=JSON.stringify([frame(rgbRow,48,1),frame(redRow,17,0)]);
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+nativeTiffFixture+`
import base64, io

def webp(image):
    encoded=io.BytesIO()
    image.save(encoded,'WEBP',lossless=True,exact=True)
    return encoded.getvalue()

with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'素材.tif'; dest=source.with_suffix('.png')
    p3=profile_bytes('display-p3')
    args=dict(name=source.name,source=source,destination=dest,workingSpace='display-p3')
    zstd_blocks=list(map(base64.b64decode,json.loads(sys.argv[1])))
    rgb={256:20,257:65,258:(8,)*3,262:2,277:3,278:48,34675:p3}
    write_tiff(source,rgb,zstd_blocks,codec=50000)
    native_photo(args)
    with Image.open(dest) as im:
        assert im.mode=='RGB' and im.size==(20,65) and im.info['icc_profile']==p3
        assert im.tobytes()==bytes([21,44,58,52,66,190])*10*48+bytes([226,1,22,82,60,242])*10*17
    for bad in (zstd_blocks[1][:-1],zstd_blocks[1][:-1]+bytes([zstd_blocks[1][-1]^1]),zstd_blocks[0]):
        write_tiff(source,rgb,[zstd_blocks[0],bad],codec=50000)
        try: native_photo(args)
        except ValueError as error: assert '无法读取贴图' in str(error)
        else: raise AssertionError('invalid Zstandard TIFF block accepted')

    opaque=Image.new('RGB',(7,4),(228,29,80))
    alpha=Image.frombytes('RGBA',(7,1),bytes([11,30,100,72,196,90,37,218,28,220,81,39,210,9,106,181,
                                              254,251,30,51,54,49,212,11,153,26,97,249]))
    rgba={256:7,257:5,258:(8,)*4,262:2,277:4,278:4,338:2,34675:p3}
    write_tiff(source,rgba,[webp(opaque),webp(alpha)],codec=50001)
    native_photo(args)
    with Image.open(dest) as im:
        assert im.mode=='RGBA' and im.size==(7,5) and im.info['icc_profile']==p3
        assert im.tobytes()==opaque.convert('RGBA').tobytes()+alpha.tobytes()
    # The same pixel count with the wrong strip dimensions must be rejected.
    write_tiff(source,rgba,[webp(opaque),webp(alpha.transpose(Image.Transpose.TRANSPOSE))],codec=50001)
    try: native_photo(args)
    except ValueError as error: assert '无法读取贴图' in str(error)
    else: raise AssertionError('incorrect WebP geometry accepted')
`,frames,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('native TIFF opens indexed coverage and keeps palette colors through orientation and placement',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+nativeTiffFixture+`
import lzma

with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'索引和透明度.tif'
    dest=source.with_suffix('.png')
    p3=profile_bytes('display-p3')
    palette=[(i*31%256,i*87%256,i*13%256) for i in range(256)]
    samples=[(i*11%256,i*17%256) for i in range(77)]
    image=Image.new('PA',(11,7))
    image.putpalette([channel for entry in palette for channel in entry])
    image.putdata(samples)
    expected=Image.frombytes('RGBA',image.size,bytes(c for index,a in samples for c in (*palette[index],a)))
    expected=expected.transpose(Image.Transpose.ROTATE_270)
    place=dict(name=source.name,source=source,destination=dest,workingSpace='display-p3')
    open_doc=dict(name=source.name,source=source,destination=dest,
                  openWorkingSpace='auto',documentInfo=dest.with_suffix('.info.json'))

    def check():
        for operation in (place,open_doc):
            native_photo(operation)
            with Image.open(dest) as result:
                assert result.mode=='RGBA' and result.size==expected.size
                assert result.info['icc_profile']==p3 and result.tobytes()==expected.tobytes()

    for options in (dict(compression='tiff_lzw'),dict(big_tiff=True)):
        image.save(source,tiffinfo={274:6},icc_profile=p3,**options)
        check()
    # LZMA, big-endian TIFF, two planes and a short final strip.
    table=[c*257 for plane in zip(*palette) for c in plane]
    blocks=[lzma.compress(bytes(sample[band] for sample in samples[row*11:(row+4)*11]))
            for band in (0,1) for row in (0,4)]
    write_tiff(source,{256:11,257:7,258:(8,8),262:3,274:6,277:2,278:4,284:2,
                       320:table,338:2,34675:p3},blocks,big_endian=True)
    check()
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('native TIFF preserves raw and compressed full-resolution YCbCr color through ICC and orientation',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+nativeTiffFixture+`
from PIL import ImageOps

with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'色度.tif'
    dest=source.with_suffix('.png')
    p3=profile_bytes('display-p3')
    pixels=bytes(c for i in range(37*53) for c in (i*17%256,i*71%256,i*107%256))
    image=Image.frombytes('YCbCr',(37,53),pixels)
    limited={529:tuple(map(TiffImagePlugin.IFDRational,(.2126,.7152,.0722))),
             532:(16,235,128,240,128,240)}
    args=dict(name=source.name,source=source,destination=dest,workingSpace='display-p3')
    for options in (('raw',{}),('tiff_deflate',{}),('tiff_deflate',limited)):
        codec, color=options
        image.save(source,compression=codec,tiffinfo={530:(1,1),274:6,**color},icc_profile=p3)
        native_photo(args)
        with Image.open(source) as reference, Image.open(dest) as result:
            expected=ImageOps.exif_transpose(reference).convert('RGB')
            assert result.size==(53,37) and result.info['icc_profile']==p3 and result.tobytes()==expected.tobytes()
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('native TIFF decodes subsampled YCbCr strips and tiles including partial data units',
  {skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+nativeTiffFixture+`
from io import BytesIO
import lzma, zlib
from PIL import ImageOps

def raw_units(width,height,h,v,seed):
    units=((width+h-1)//h)*((height+v-1)//v)
    return bytes((i*29+seed*17)%256 for i in range(units*(h*v+2)))

def compressed(payload,codec):
    if codec==8: return zlib.compress(payload)
    if codec==34925: return lzma.compress(payload)
    stream=BytesIO()
    Image.frombytes('L',(len(payload),1),payload).save(stream,format='TIFF',
        compression={5:'tiff_lzw',32773:'packbits'}[codec])
    with Image.open(stream) as tags:
        offset,=tags.tag_v2[273]
        length,=tags.tag_v2[279]
        return stream.getvalue()[offset:offset+length]

with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'相片.tiff'
    dest=source.with_suffix('.png')
    info=source.with_suffix('.json')
    p3=profile_bytes('display-p3')
    args=dict(name=source.name,source=source,destination=dest,workingSpace='display-p3')
    for codec,h,v,tiled in [(8,2,2,False),(5,2,1,False),(32773,2,2,False),(34925,2,2,False),(8,4,2,True)]:
        width,height=21,17
        tags={256:width,257:height,258:(8,8,8),262:6,274:6,277:3,34675:p3}
        if codec!=34925: tags[530]=(h,v) # The TIFF default is 2×2.
        if codec==8: tags[532]=(16,235,128,240,128,240)
        if tiled:
            tags.update({322:16,323:16})
            blocks=[raw_units(16,16,h,v,i) for i in range(4)]
        else:
            tags[278]=8
            blocks=[raw_units(width,min(8,height-y),h,v,y) for y in range(0,height,8)]
        write_tiff(source,tags,[compressed(block,codec) for block in blocks],tiled=tiled,
                   big_endian=codec==5,codec=codec)
        with Image.open(source) as reference:
            expected=ImageOps.exif_transpose(reference).convert('RGB')
        native_photo(args)
        with Image.open(dest) as actual:
            assert actual.size==(height,width) and actual.info['icc_profile']==p3
            assert actual.tobytes()==expected.tobytes(), (codec,h,v,tiled)
        native_photo(dict(args,openWorkingSpace='auto',documentInfo=info))
        with Image.open(dest) as actual:
            assert actual.info['icc_profile']==p3 and actual.convert('RGB').tobytes()==expected.tobytes()
            assert json.loads(info.read_bytes())['colorSpace']=='display-p3'
        if codec==8 and not tiled:
            write_tiff(source,tags,[compressed(block,codec) for block in blocks[:-1]]+
                       [compressed(blocks[-1][:-1],codec)],codec=codec)
            try: native_photo(args)
            except ValueError as error: assert '无法读取贴图' in str(error),str(error)
            else: raise AssertionError('truncated subsampled block accepted')
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('a tagged CMYK photo converts directly into the working RGB space while its four ink channels are intact',
  {skip:!existsSync(photoTool)?'build the Rust workbench tools':!existsSync(cmykProfile)?'requires a local CMYK ICC profile':false},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+`
from io import BytesIO
from pathlib import Path
import sys,tempfile
from PIL import Image,ImageCms
from tests.python_reference.image_color_spaces import profile_bytes
with tempfile.TemporaryDirectory() as folder:
    source=Path(folder)/'inks.jpg'
    colors=Image.new('CMYK',(3,1));colors.putdata([(220,100,0,20),(0,163,207,33),(0,0,0,140)])
    colors.save(source,quality=100,icc_profile=Path(sys.argv[1]).read_bytes())
    for space in ('srgb','display-p3','acescg'):
        target=profile_bytes(space);dest=Path(folder)/'converted.png'
        native_photo(dict(name='照片.jpeg',source=source,destination=dest,workingSpace=space))
        with Image.open(source) as im:
            proof=ImageCms.profileToProfile(im,BytesIO(im.info['icc_profile']),BytesIO(target),
                outputMode='RGB',renderingIntent=ImageCms.Intent.RELATIVE_COLORIMETRIC)
        with Image.open(dest) as out:
            assert out.info['icc_profile']==target and out.tobytes()==proof.tobytes()
`,cmykProfile,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('a press-profile TIFF puts transparency on white in linear light before producing four ink channels',
  {skip:!existsSync(photoTool)?'build the Rust workbench tools':!existsSync(cmykProfile)?'requires a local CMYK ICC profile':false},()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
from pathlib import Path
import sys
import numpy as np
from PIL import Image,ImageCms
from tests.python_reference.image_color_spaces import decode,encode,profiled_copy,profile_bytes
target=Path(sys.argv[1]).read_bytes()
# Black at 128/255 on white gives sRGB 187. Direct mixing in encoded space would give 127.
rgba=np.array([[[12,39,78,0],[0,0,0,128],[15,155,220,255]]],np.uint8)
paper=Image.fromarray(np.array([[[255,255,255],[187,187,187],[15,155,220]]],np.uint8))
for key,intent,bpc in [('perceptual',0,False),('relative',1,False),('relative',1,True),('saturation',2,True),('absolute',3,False)]:
    with Image.open(BytesIO(profiled_copy(rgba,'srgb',target,'CMYK',key,black_point=bpc))) as actual:
        expected=ImageCms.profileToProfile(paper,BytesIO(profile_bytes('srgb')),BytesIO(target),outputMode='CMYK',renderingIntent=intent,flags=ImageCms.Flags.BLACKPOINTCOMPENSATION if bpc else 0)
        assert actual.format=='TIFF' and actual.mode=='CMYK' and actual.size==(3,1)
        assert actual.info['icc_profile']==target and actual.tobytes()==expected.tobytes()
        for x in range(3):
            point=profiled_copy(rgba[:,x:x+1],'srgb',target,'CMYK',key,{'point':[x,0]},black_point=bpc)
            assert point==bytes(expected.getpixel((x,0)))
        def proof(options):
            settings={'space':'srgb','paper':False,**options}
            result=Image.open(BytesIO(profiled_copy(rgba,'srgb',target,'CMYK',key,settings,black_point=bpc)))
            return np.asarray(result)[:,3:,:3]
        for channel in 'CMYK':
            plate=proof({'plate':channel})
            np.testing.assert_array_equal(plate,np.repeat((255-np.asarray(expected.getchannel(channel)))[:,:,None],3,axis=2))
        total=np.asarray(expected,dtype=float).sum(axis=2)*100/255
        for limit in (0,100,400):
            warning=proof({'plate':'limit','inkLimit':limit})
            np.testing.assert_array_equal(np.all(warning==[241,113,46],axis=2),total>limit)
            assert np.all(warning[:,:,0][total<=limit]==warning[:,:,2][total<=limit])

# An opaque patch in a mixed-coverage gray strip uses neutral working
# light, while an entirely opaque strip retains its existing input codes.
gray=np.broadcast_to(np.array([12,210,77,255],np.uint8),(129,2,4)).copy()
gray[0,0,3]=127
alpha=gray[:128,:,3:4].astype(np.float32)/255
light=decode(gray[:128,:,:3].astype(np.float32)/255,'gray-g22')
matte=np.rint(encode(light*alpha+1-alpha,'gray-g22')[:,:,0]*255).astype(np.uint8)
gray_samples=gray[:,:,0].copy()
gray_samples[:128]=matte
reference=ImageCms.profileToProfile(Image.fromarray(gray_samples),BytesIO(profile_bytes('gray-g22')),
                                   BytesIO(target),outputMode='CMYK',renderingIntent=1)
with Image.open(BytesIO(profiled_copy(gray,'gray-g22',target,'CMYK','relative'))) as actual:
    assert actual.tobytes()==reference.tobytes()
`,cmykProfile],{cwd:new URL('..',import.meta.url)});
});

test('RGB output profile applies all four intents to straight color and retains the full alpha byte',{skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
import numpy as np
from PIL import Image,ImageCms
from tests.python_reference.image_color_spaces import profile_bytes,profiled_copy
rgba=np.array([[[180,130,55,0],[14,127,251,47],[204,96,64,255]]],np.uint8)
source=profile_bytes('acescg');target=profile_bytes('display-p3')
for key,intent in [('relative',1),('perceptual',0),('saturation',2),('absolute',3)]:
    with Image.open(BytesIO(profiled_copy(rgba,'acescg',target,'RGB',key))) as actual:
        expected=ImageCms.profileToProfile(Image.fromarray(rgba),BytesIO(source),BytesIO(target),outputMode='RGBA',renderingIntent=intent)
        assert actual.info['icc_profile']==target and actual.tobytes()==expected.tobytes()
        # This output device uses P3 itself. The right-hand proof should display
        # the RGB values delivered to it unchanged, including fully hidden RGB.
        with Image.open(BytesIO(profiled_copy(rgba,'acescg',target,'RGB',key,{'space':'display-p3','paper':False}))) as pair:
            assert pair.size==(6,1) and pair.info['icc_profile']==target
            assert pair.crop((3,0,6,1)).tobytes()==actual.tobytes()
            assert list(pair.getchannel('A').getdata())==[0,47,255]*2
# Proof uses the exact quantized gray device codes and preserves source alpha,
# including reversed row views from the compositor.
stacked=np.concatenate((rgba,np.roll(rgba,1,axis=1)),axis=0)[::-1]
gray=profile_bytes('gray-g22')
prepared=Image.fromarray(stacked)
expected=ImageCms.profileToProfile(prepared.convert('RGB'),BytesIO(source),BytesIO(gray),
                                   outputMode='L',renderingIntent=1)
with Image.open(BytesIO(profiled_copy(stacked,'acescg',gray,'GRAY','relative'))) as out:
    assert out.mode=='LA' and out.info['icc_profile']==gray
    assert out.getchannel('L').tobytes()==expected.tobytes()
    assert out.getchannel('A').tobytes()==prepared.getchannel('A').tobytes()
with Image.open(BytesIO(profiled_copy(stacked,'acescg',gray,'GRAY','relative',
                                     {'space':'display-p3','paper':False}))) as proof:
    right=proof.crop((3,0,6,2))
    preview=ImageCms.profileToProfile(expected,BytesIO(gray),BytesIO(target),outputMode='RGB',renderingIntent=1)
    preview.putalpha(prepared.getchannel('A'))
    assert right.tobytes()==preview.tobytes()
`],{cwd:new URL('..',import.meta.url)});
});

test('framed linked sources and final exports match the full editing grid for odd sizes, soft masks and fractional crops',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import document_pixel, document_pixels, composite_document, framed_pixels, framed_composite
ink=dict(uv=True,radius=.007,hardness=.65,color='#fb5222',opacity=.74,flow=.4,spacing=.15,erase=False,
    stamps=[[.492,.494],[.496,.498],[.502,.501],[.509,.505]])
mask=dict(uv=True,radius=.004,hardness=.5,opacity=.8,spacing=.2,value=0,stamps=[[.499,.497],[.504,.502]])
layer=dict(id='paint',kind='pixel',visible=True,opacity=.87,blend='normal',maskEnabled=True,maskBase=1,
    strokes=[ink],maskStrokes=[mask],maskFeather=4.5)
doc=dict(width=127,height=53,colorSpace='adobe-rgb',layers=[layer])
reference=composite_document(doc,{},4096)
for frame in [None,[1987.25,2026.75,106.5,69.5]]:
    if frame: doc['frame']=frame
    wanted=framed_pixels(reference,doc)
    assert 0<wanted[:,:,3].max()<255 and len(np.unique(wanted[:,:,3]))>16
    np.testing.assert_array_equal(framed_composite(doc,{},(127,53),resolution=4096),wanted)
    for x,y in [(0,0),(63,24),(85,35),(126,52)]:
        np.testing.assert_array_equal(document_pixel(doc,{},(x,y)),wanted[y:y+1,x:x+1])
    cached=document_pixels(doc,{},4096)
    np.testing.assert_array_equal(cached,wanted)
    assert not isinstance(cached.base,np.ndarray) or cached.base.nbytes<=cached.nbytes
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
});

test('native document EXR preserves ZIP rows, linear color, soft alpha and float precision',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from pathlib import Path
from struct import pack,unpack_from
from tempfile import TemporaryDirectory
from zlib import decompress
import numpy as np
from tests.python_reference.image_color_spaces import decode
from tests.python_reference.paint_kernel import document_exr_kernel

write_document_exr=document_exr_kernel()
if write_document_exr is None:
    print('unbuilt')
    raise SystemExit(0)

def read(file,width,height,bits):
    data=file.read_bytes()
    assert unpack_from('<II',data)==(20000630,2)
    at=8; attrs={}
    while data[at]:
        end=data.index(0,at)
        name=data[at:end].decode()
        at=data.index(0,end+1)+1
        length,=unpack_from('<I',data,at)
        attrs[name]=data[at+4:at+4+length]
        at+=4+length
    at+=1
    assert attrs['compression']==bytes([3])
    channel=pack('<i4xii',1 if bits==16 else 2,1,1)
    assert attrs['channels']==b''.join(name+bytes(1)+channel for name in (b'A',b'B',b'G',b'R'))+bytes(1)
    assert unpack_from('<4i',attrs['dataWindow'])==(0,0,width-1,height-1)
    assert unpack_from('<4i',attrs['displayWindow'])==(0,0,width-1,height-1)
    rows=[]; formats=[]
    for i,y in enumerate(range(0,height,16)):
        offset,=unpack_from('<Q',data,at+i*8)
        line,length=unpack_from('<iI',data,offset)
        assert line==y
        pixels=min(16,height-y)*width*4
        raw=data[offset+8:offset+8+length]
        formats.append(length!=pixels*bits//8)
        if formats[-1]:
            delta=np.frombuffer(decompress(raw),dtype=np.uint8).copy()
            delta[1:]-=np.uint8(128)
            shuffled=np.cumsum(delta,dtype=np.uint8)
            unshuffled=np.empty_like(shuffled)
            unshuffled[::2]=shuffled[:len(shuffled)//2]
            unshuffled[1::2]=shuffled[len(shuffled)//2:]
            raw=unshuffled.tobytes()
        rows.append(np.frombuffer(raw,dtype='<f'+str(bits//8)).reshape(-1,4,width))
    return attrs,np.concatenate(rows),formats

rng=np.random.default_rng(870)
rgba=rng.integers(0,256,(51,47,4),dtype=np.uint8)
rgba[:16,:,0:3]=80
rgba[:16,:,3]=128
rgba[18::3,:,3]=0
identity=np.eye(3)
source=np.array([[.822495627,.177482652,.00002172],[.03311608,.966864215,.000019705],[.01706429,.072398638,.910537071]])
target=np.array([[.613097429,.339523166,.047379464],[.070193708,.916353881,.013452359],[.020615593,.109569795,.869814634]])
primaries=[.713,.293,.165,.830,.128,.044,.32168,.33767]
with TemporaryDirectory() as directory:
    file=Path(directory)/'二维浮点 画布 🎨.exr'
    covered=set()
    for pixels,space in ((rgba[::-1,2:45],'display-p3'),(rgba[:1,:1],'gray-g22'),
                         (rgba[:,::2],'rec2020'),(rgba[::-1,1:43],'prophoto-rgb')):
        lut=decode(np.arange(256,dtype=np.float32)/255,space)
        for bits in (16,32):
            for source_matrix,inverse_source,target_matrix,transform in (
                (None,False,None,identity),(source,False,target,target@source),
                (source,True,target,target@np.linalg.inv(source)),(source,True,None,np.linalg.inv(source)),
            ):
                settings=dict(bitDepth=bits,space='lin_ap1_scene',primaries=primaries,
                              sourceMatrix=None if source_matrix is None else source_matrix.ravel().tolist(),
                              inverseSource=inverse_source,
                              targetMatrix=None if target_matrix is None else target_matrix.ravel().tolist())
                h,w=pixels.shape[:2]
                dtype='<f'+str(bits//8)
                alpha=pixels[:,:,3].astype(np.float32)/255
                linear=(lut[pixels[:,:,:3]]@transform.astype(np.float32).T)*alpha[:,:,None]
                reference=np.empty((h,4,w),dtype=dtype)
                reference[:,0]=alpha
                reference[:,1:]=linear[:,:,::-1].transpose(0,2,1)
                write_document_exr(file,pixels,space,settings)
                tags,actual,formats=read(file,w,h,bits)
                covered.update(formats)
                assert tags['colorInteropID']==b'lin_ap1_scene'
                np.testing.assert_array_equal(unpack_from('<8f',tags['chromaticities']),np.array(primaries,dtype=np.float32))
                np.testing.assert_array_equal(actual[:,0],reference[:,0])
                if transform is identity:
                    assert actual.tobytes()==reference.tobytes()
                elif bits==32:
                    # Dot products may fuse multiply/add on different BLAS
                    # kernels. Bound the error by the sum of absolute terms.
                    limit=4*np.finfo('f4').eps*np.abs(transform).sum(axis=1)[::-1]
                    assert np.all(np.abs(actual[:,1:]-reference[:,1:])<=limit[None,:,None])
                else:
                    assert np.all((actual==reference)|(actual==np.nextafter(reference,np.float16(np.inf)))|
                                  (actual==np.nextafter(reference,np.float16(-np.inf))))
    assert covered=={False,True}
    with np.testing.assert_raises_regex(OSError,'写入 OpenEXR 失败'):
        write_document_exr(file.parent/'缺失目录'/file.name,rgba,'display-p3',settings)
    with np.testing.assert_raises_regex(ValueError,'8 位 RGBA'):
        write_document_exr(file.parent/'bad.exr',rgba[:0],'display-p3',settings)
    assert not (file.parent/'bad.exr').exists()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to verify document EXR parity');
  else assert.equal(outcome.trim(),'native');
});

test('native bicubic resize preserves framed pixels, soft alpha and coverage',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_documents import document_frame,embedded_image_assets,framed_pixels,resize_document_bytes
from tests.python_reference.paint_kernel import bicubic_resize_kernel,framed_document_kernel
from tests import document_image_reference as reference

resize=bicubic_resize_kernel()
if resize is None:
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(617)
rgba=rng.integers(0,256,(97,143,4),dtype=np.uint8)
rgba[:14,:,3]=0
rgba[14:24,:,3]=255
rgba[24:47,:,3]=np.arange(23)[:,None]*9
cases=[(rgba,(143,97),None),(rgba,(67,49),None),(rgba,(121,18),None),
       (rgba,(143,53),None),(rgba,(99,97),None),(rgba,(152,107),None),
       (rgba,(79,53),(12.175,9.25,116.8,85.65)),
       (rgba,(143,97),(12.175,9.25,116.8,85.65)),
       (rgba[::-1,23:119],(101,37),None),(rgba[::2,::3],(53,13),None),
       (rgba[:1,:1],(31,19),None),(rgba,(1,1),None)]
for data,target,box in cases:
    for pixels in (data,data[:,:,3]):
        expected=reference.resize_pixels(pixels,target,box)
        with patch('PIL.Image.fromarray',side_effect=AssertionError('used the old Pillow resize')):
            np.testing.assert_array_equal(resize_document_bytes(pixels,target,box),expected)
for frame in ([406,499,2013,1951],[412.6,394.2,2113.7,1678.3]):
    doc=dict(width=121,height=58,frame=frame)
    plan=framed_document_kernel()[0](rgba.shape[:2][::-1],(121,58),document_frame(doc),None,None,None)
    left,top=plan.origin
    width,height=plan.shape
    expected=reference.resize_pixels(rgba[top:top+height,left:left+width],tuple(plan.target),tuple(plan.region))
    with patch('PIL.Image.fromarray',side_effect=AssertionError('framed pixels did not use Rust')):
        np.testing.assert_array_equal(framed_pixels(rgba,doc),expected)

layers=[dict(embedded=dict(documentId='source',width=67,height=49))]
documents={'source':dict(colorSpace='srgb',layers=[])}
key=('source',67,49,'srgb')
with patch('tests.python_reference.image_documents.document_pixels',return_value=rgba):
    expected=reference.premultiply(reference.resize_pixels(rgba,(67,49)),'srgb')
    with patch('PIL.Image.fromarray',side_effect=AssertionError('embedded pixels did not use Rust')):
        np.testing.assert_array_equal(embedded_image_assets(layers,documents,{})[key],expected)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to verify resize pixel parity');
  else assert.equal(outcome.trim(),'native');
});

test('opening source artwork chooses its actual profile and converts oriented, gray and raw pixels correctly',{skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+`
import json,tempfile,sys
from io import BytesIO
from pathlib import Path
import numpy as np
from PIL import Image,ImageCms,ImageOps
from tests.python_reference.image_color_spaces import profile_bytes

with tempfile.TemporaryDirectory() as folder:
    root=Path(folder)
    dest=root/'opened.png'
    def open_file(file,target='auto',**extra):
        native_photo(dict(source=str(file),destination=str(dest),name=file.name,
                     openWorkingSpace=target,documentInfo=str(root/'info.json'),**extra))
        return Image.open(dest),json.loads((root/'info.json').read_text(encoding='utf-8'))
    source=root/'gray.tif'
    a=np.array([[0,128,257,16384,65535]],dtype=np.uint16)
    Image.fromarray(a).save(source,icc_profile=profile_bytes('gray-linear'))
    with open_file(source)[0] as result:
        assert result.size==(5,1) and result.mode=='LA'
        assert np.array_equal(np.asarray(result)[:,:,0],((a.astype(np.uint32)+128)//257))
        assert result.info['icc_profile']==profile_bytes('gray-linear')
    source=root/'oriented.jpg'
    picture=Image.new('RGB',(8,5),(105,45,160))
    picture.paste((190,22,17),(0,0,4,5))
    exif=Image.Exif();exif[274]=6
    picture.save(source,quality=100,subsampling=0,icc_profile=profile_bytes('adobe-rgb'),exif=exif)
    output,info=open_file(source,'linear-p3')
    with output, Image.open(source) as original:
        expected=ImageCms.profileToProfile(ImageOps.exif_transpose(original),BytesIO(original.info['icc_profile']),
                  BytesIO(profile_bytes('linear-p3')),outputMode='RGB',renderingIntent=1)
        assert info['colorSpace']=='linear-p3' and output.size==(5,8)
        np.testing.assert_array_equal(np.asarray(output.convert('RGB')),np.asarray(expected))
    with open_file(source,'linear')[0] as output, Image.open(source) as original:
        np.testing.assert_array_equal(np.asarray(output),np.asarray(ImageOps.exif_transpose(original).convert('RGBA')))
        assert 'icc_profile' not in output.info
    source=root/'oriented.webp'
    cover=Image.new('RGBA',(2,3));cover.putdata([(22,70,103,121),(6,17,4,53),(0,2,45,82),
        (21,117,5,134),(29,68,37,166),(32,17,98,202)])
    cover.save(source,lossless=True,icc_profile=profile_bytes('display-p3'),exif=exif)
    output,info=open_file(source)
    with output:
        assert info['colorSpace']=='display-p3' and output.size==(3,2)
        assert output.tobytes()==cover.transpose(Image.Transpose.ROTATE_270).tobytes()
    native_photo(dict(name=source.name,source=source,destination=dest,workingSpace='srgb'))
    with Image.open(dest) as placed:
        assert placed.info['icc_profile']==profile_bytes('display-p3')
        assert placed.tobytes()==cover.transpose(Image.Transpose.ROTATE_270).tobytes()
    # Project placement bakes the composition profile. Data maps keep the authored samples.
    import base64
    payload=base64.b64encode(source.read_bytes())
    oriented=cover.transpose(Image.Transpose.ROTATE_270)
    for working in ('srgb','display-p3','gray-g22','linear'):
        stage=root/working
        stage.mkdir()
        manifest=stage/'maps.json'
        manifest.write_text(json.dumps([dict(name=source.name,source=str(stage/'raw'),
            destination=str(stage/'photo.png'),workingSpace=working)]),encoding='utf8')
        meta=json.loads(subprocess.check_output([sys.argv[-1],'prepare-document-photo',manifest,str(len(payload))],input=payload))[0]
        with Image.open(stage/'prepared'/('paint-'+meta['id']+'.png')) as placed:
            target=profile_bytes('display-p3' if working=='linear' else working)
            assert placed.info['icc_profile']==target and placed.size==oriented.size
            expected=oriented if working in ('display-p3','linear') else ImageCms.profileToProfile(
                oriented.convert('RGB'),BytesIO(profile_bytes('display-p3')),BytesIO(target),
                outputMode='L' if working=='gray-g22' else 'RGB',renderingIntent=1)
            if expected is not oriented:
                expected.putalpha(oriented.getchannel('A'))
            assert placed.mode==expected.mode and placed.tobytes()==expected.tobytes(),working
    source=root/'lab.tif'
    lab=ImageCms.ImageCmsProfile(ImageCms.createProfile('LAB')).tobytes()
    Image.new('LAB',(3,2),(180,160,132)).save(source,icc_profile=lab)
    output,info=open_file(source)
    with output,Image.open(source) as original:
        ref=ImageCms.profileToProfile(original,BytesIO(lab),BytesIO(profile_bytes('prophoto-rgb')),outputMode='RGB',renderingIntent=1)
        assert info['colorSpace']=='prophoto-rgb' and output.tobytes()==ref.tobytes()
    untagged=root/'untagged.png';picture.save(untagged)
    tag=root/'scanner.icc';tag.write_bytes(profile_bytes('adobe-rgb'))
    expected=ImageCms.profileToProfile(picture,BytesIO(tag.read_bytes()),BytesIO(profile_bytes('srgb')),renderingIntent=1)
    for hint in [dict(sourceSpace='adobe-rgb'),dict(profileFile=str(tag))]:
        output,info=open_file(untagged,'srgb',**hint)
        with output:np.testing.assert_array_equal(np.asarray(output.convert('RGB')),np.asarray(expected))
        assert info['sourceProfile'].startswith('指定')
    tag.write_bytes(profile_bytes('gray-linear'))
    try: open_file(untagged,'auto',profileFile=str(tag))
    except ValueError as error: assert '与图片通道不匹配' in str(error)
    else: raise AssertionError('accepted a gray profile for a color file')
    source=root/'too-wide.png';Image.new('RGB',(8193,1)).save(source)
    try:open_file(source)
    except ValueError as error:assert '8192' in str(error)
    else:raise AssertionError('oversize image silently resized')
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('PNG cICP primaries reach document pixels and automatic material sampling ahead of a fallback ICC',{skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+`
import json,tempfile
from io import BytesIO
from pathlib import Path
import numpy as np
from PIL import Image,ImageCms,PngImagePlugin
from tests.python_reference.image_color_spaces import profile_bytes
from tests.document_image_reference import image_input
from tests.python_reference.material_graph import decode_image
with tempfile.TemporaryDirectory() as folder:
 root=Path(folder);file=root/'art.png';dest=root/'opened.png';info=root/'info.json'
 rgba=np.array([[[99,64,30,255],[156,77,125,167],[43,94,50,71]]],dtype=np.uint8)
 def save(code,icc=None):
  meta=PngImagePlugin.PngInfo();meta.add(b'cICP',bytes(code))
  Image.fromarray(rgba).save(file,pnginfo=meta,icc_profile=icc)
 def open_as(target):
  native_photo(dict(name=file.name,source=str(file),destination=str(dest),documentInfo=str(info),openWorkingSpace=target))
 for code,space in [((12,13,0,1),'display-p3'),((9,8,0,1),'linear-rec2020'),((1,1,0,1),'rec709')]:
  save(code,profile_bytes('srgb'))
  open_as('auto')
  assert json.loads(info.read_text())['colorSpace']==space
  with Image.open(dest) as out:np.testing.assert_array_equal(np.asarray(out),rgba)
  expected=np.asarray(ImageCms.profileToProfile(Image.fromarray(rgba),BytesIO(profile_bytes(space)),BytesIO(profile_bytes('srgb')),outputMode='RGBA',renderingIntent=1))
  with Image.open(file) as im: np.testing.assert_array_equal(image_input(im,'srgb')[0],expected)
  np.testing.assert_array_equal(decode_image(file,'RGBA',profile='auto'),expected)
  np.testing.assert_array_equal(decode_image(file,'RGBA'),rgba)
  open_as('srgb')
  with Image.open(dest) as out:np.testing.assert_array_equal(np.asarray(out),expected)
 save((9,16,0,1));open_as('linear')
 with Image.open(dest) as out:np.testing.assert_array_equal(np.asarray(out),rgba)
 try:open_as('auto')
 except ValueError as error:assert 'HDR PQ' in str(error)
 else:raise AssertionError('untagged HDR was treated as SDR')
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('16-bit gray ramps and coverage survive opening, placement, and material sampling',{skip:!existsSync(photoTool)&&'build the Rust workbench tools'},()=>{
  execFileSync(pythonExecutable(),['-B','-c',nativePhoto+`
import json, struct, tempfile, zlib
from pathlib import Path
import numpy as np
from PIL import Image
from tests.python_reference.image_color_spaces import profile_bytes
from tests.document_image_reference import image_input
from tests.python_reference.material_graph import decode_image
def chunk(kind, data):
    return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data))
with tempfile.TemporaryDirectory() as temp:
    root=Path(temp);source=root/'ramp.png';dest=root/'opened.png';info=root/'doc.json'
    values=np.array([0,255,256,32767,32768,65535],dtype='>u2')
    for explicit_alpha in (False,True):
        header=struct.pack('>IIBBBBB',len(values),1,16,4 if explicit_alpha else 0,0,0,0)
        profile=chunk(b'iCCP',b'Gray'+bytes(2)+zlib.compress(profile_bytes('gray-linear')))
        key=b'' if explicit_alpha else chunk(b'tRNS',struct.pack('>H',32767))
        raw=np.stack([values, values[::-1]],axis=1).astype('>u2') if explicit_alpha else values
        source.write_bytes(bytes.fromhex('89504e470d0a1a0a')+chunk(b'IHDR',header)+profile+key+
                           chunk(b'IDAT',zlib.compress(bytes(1)+raw.tobytes()))+chunk(b'IEND',b''))
        # Pillow's packed 16-bit gray+alpha decoder exposes the upper byte of
        # both channels. Single-channel gray retains the entire original word.
        gray=(values.astype(np.uint32)//256 if explicit_alpha else (values.astype(np.uint32)+128)//257).astype(np.uint8)
        alpha=gray[::-1] if explicit_alpha else np.where(values==32767,0,255).astype(np.uint8)
        expected=np.stack([gray,gray,gray,alpha],axis=1)[None,:,:]
        native_photo(dict(source=str(source),name=source.name,destination=str(dest),documentInfo=str(info),openWorkingSpace='auto'))
        meta=json.loads(info.read_text())
        assert meta['colorSpace']=='gray-linear' and meta['bitDepth']==16
        # The opened document now keeps 16-bit gray+alpha, with tRNS expanded
        # before conversion. Pillow's 8-bit view exposes each high byte.
        assert dest.read_bytes()[24:26]==bytes([16,4])
        opened=expected.copy()
        opened[:,:,:3]=(values >> 8)[None,:,None]
        with Image.open(dest) as im:np.testing.assert_array_equal(np.asarray(im.convert('RGBA')),opened)
        with Image.open(source) as im:np.testing.assert_array_equal(image_input(im,'linear',(1,0,5,1))[0],expected[:,1:5])
        np.testing.assert_array_equal(decode_image(source,'RGBA'),expected)
`,photoTool],{cwd:new URL('..',import.meta.url)});
});


test('the native transform tile covers both the erased and newly occupied shape pixels',()=>{
  const shape={id:'badge',kind:'shape',visible:true,opacity:.7,blend:'normal',x:.45,y:.4,rotation:13,
    scale:.018,stretch:[1,.8],maskEnabled:false,maskBase:1,
    shape:{kind:'ellipse',width:90,height:52,fill:'#ffa552',stroke:null,strokeWidth:0,cornerRadius:0}};
  const original={colorSpace:'srgb',layers:[shape]},after=structuredClone(original);
  const operation={op:'image',documentId:'design',action:'layoutLayers',
    transforms:[{layerIds:['badge'],pivot:[shape.x,shape.y],offset:[.0154,.005],angle:31,scale:1.15}]};
  const [left,top,right,bottom]=layoutDamage(original.layers,{},operation);
  const update={action:'updateLayer',layerId:shape.id,patch:{x:shape.x+.0154,y:shape.y+.005}};
  const oldBox=layoutDamage(original.layers,{}, {...update,patch:{opacity:.5}});
  const movedBox=layoutDamage(original.layers,{},update);
  assert.deepEqual(movedBox.slice(0,2),oldBox.slice(0,2));
  assert.ok(Math.abs(movedBox[2]-oldBox[2]-.0154)<1e-12);
  assert.ok(Math.abs(movedBox[3]-oldBox[3]-.005)<1e-12);
  assert.equal(layoutDamage([shape,{id:'adjust',kind:'adjustment'}],{},update),null);
  assert.equal(layoutDamage([{...shape,clipped:true}],{},operation),null);
  const box=[Math.floor(left*4096)-2,Math.floor(top*4096)-2,256];
  assert.ok(right*4096+2<box[0]+256 && bottom*4096+2<box[1]+256);
  imageDocumentOperation({imageDocuments:{design:after}},operation,{requireUnlocked(){}});
  execFileSync(pythonExecutable(),['-B','-c',`
import json,sys,numpy as np
from tests.python_reference.image_documents import composite_document,exact_stroke_window
a,b,box=json.load(sys.stdin)
before=composite_document(a,{},4096)
final=composite_document(b,{},4096)
assert np.count_nonzero((before[:,:,3]!=0)&(final[:,:,3]==0))>100
assert np.count_nonzero((before[:,:,3]==0)&(final[:,:,3]!=0))>100
x,y,side=box
before[y:y+side,x:x+side]=exact_stroke_window(b,{},box,None)
assert np.array_equal(before,final)
`],{cwd:new URL('..',import.meta.url),input:JSON.stringify([original,after,box])});
});

test('a wide native tile includes a distant translated fill and its active adjustment',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import json,subprocess,sys
from pathlib import Path
import numpy as np
from tests.python_reference.image_documents import exact_stroke_window,composite_document
def layer(id,strokes,**extra):
    return dict(id=id,kind='pixel',visible=True,opacity=1,blend='normal',maskEnabled=False,strokes=strokes,**extra)
def fill(rect,color):
    return dict(uv=True,rect=rect,color=color,opacity=.6,erase=False)
moved=layer('ink',[fill([.45,.50,.53,.56],'#ee22bb'),dict(transformUV=dict(rect=[0,0,1,1],
    offset=[-.36,.105],scale=[1,1],angle=0,interpolation='linear'))],parentId='group')
group=dict(id='group',kind='group',opacity=1,blend='passThrough',visible=True,maskEnabled=False)
tone=dict(id='tone',kind='adjustment',parentId='group',opacity=.65,blend='normal',visible=True,
    adjustment=dict(type='invert'),maskEnabled=True,maskBase=0,
    maskStrokes=[dict(uv=True,rect=[.15,.6,.18,.68],value=1,opacity=.8)])
doc=dict(colorSpace='srgb',layers=[group,moved,tone,layer('overlay',[fill([.6,.5,.65,.55],'#11aa55')])])
full=composite_document(doc,{},4096)
x,y,s=2100,1700,1024
tile=exact_stroke_window(doc,{},[x,y,s],None)
assert tile is not None and np.any(tile[:,:,3]) and np.array_equal(tile,full[y:y+s,x:x+s])
x,y,s=400,1000,2048
dest=exact_stroke_window(doc,{},[x,y,s],None)
assert dest is not None and np.array_equal(dest,full[y:y+s,x:x+s])
marked,plain = (dest[int(.63*4096)-y,int(u*4096)-x] for u in (.16,.12))
assert marked[3]==plain[3]>0 and np.any(marked[:3]!=plain[:3])
if Path(sys.argv[1]).is_file():
    for box in ([2100,1700,1024],[400,1000,2048]):
        x,y,s=box
        request=dict(imageDocumentId='art',paint={'imageDocuments':{'art':doc}},assets={},
                     liveResolution=1024,imageWindow=box,imageWindowOnly=True)
        native=subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(request).encode())
        assert native==b'W'+full[y:y+s,x:x+s].tobytes(),box
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('Rust drawing drafts and thumbnails match reduced frames and unsupported window fallback',
     {skip:!existsSync(photoTool)},()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import json,subprocess,sys
from tests.python_reference.paint_worker import live_pixels

ink=dict(id='view',kind='pixel',visible=True,opacity=.74,blend='normal',maskEnabled=True,
         maskBase=.3,maskFeather=4.2,
         maskStrokes=[dict(uv=True,rect=[.49,.46,.51,.53],opacity=.83,value=1)],
         strokes=[dict(uv=True,rect=[.24,.26,.75,.67],opacity=.85,color='#749dce',erase=False)])
for bounds in ([1950,1600,200,700],[1511.5,1348.75,238.5,1130.5]):
    doc=dict(colorSpace='display-p3',width=190,height=903,frame=bounds,layers=[ink])
    config=dict(imageDocumentId='art',paint={'imageDocuments':{'art':doc}},assets={})
    blur=dict(id='filter',kind='adjustment',visible=True,opacity=.8,blend='normal',maskEnabled=False,
              adjustment=dict(type='gaussianBlur',radius=19))
    for expected in (
        dict(config,liveResolution=64,imageThumbnail=True,imageViewSize=[13,64]),
        dict(config,liveResolution=512,imageViewSize=[108,512]),
        dict(config,liveResolution=512,imageViewSize=[108,512],imageInspectMask='view'),
        *(dict(config,paint={'imageDocuments':{'art':{**doc,'layers':[ink,blur]}}},
               liveResolution=256,imageViewSize=[54,256],imageWindow=[1500,1100,2048],imageWindowOnly=only)
          for only in (False,True)),
    ):
        native=subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(expected).encode())
        assert native==bytes(live_pixels(expected)),expected.keys()

import gzip,struct
jobs=[[dict(config,liveResolution=256,imageWindow=[x,y,size],imageWindowOnly=True)
       for x,y,size in pair] for pair in (((1730,1790,256),(1900,1920,256)),
                                         ((1375,1421,512),(1510,1630,512)))]
request=dict(config=dict(command='image-move-tiles',input={'imageMoveTiles':jobs}),id=37)
reply=subprocess.check_output([sys.argv[1],'image-preview-worker'],input=json.dumps(request).encode()+bytes([10]))
identifier,length=struct.unpack('<QI',reply[:12])
assert identifier==37 and length==len(reply)-12
assert gzip.decompress(reply[12:])==gzip.decompress(live_pixels({'imageMoveTiles':jobs}))
`,photoTool],{cwd:new URL('..',import.meta.url)});
});


test('Rust layout probes match 4K project picks, alpha thresholds and subpixel layer bounds',
     {skip:!existsSync(photoTool)},()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import json,struct,subprocess,sys
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
from tests.python_reference.image_documents import layout_probe,png_bytes

def layer(key,kind,**props):
    return dict(id=key,kind=kind,**(dict(visible=True,opacity=1,blend='normal',maskEnabled=False)|props))
def pixel(key,rect,color,**props):
    fill=dict(rect=rect,uv=True,color=color,opacity=1,erase=False)
    return layer(key,'pixel',strokes=[fill],**props)
with TemporaryDirectory() as folder:
    image=Path(folder)/'旋转 标志.png'
    art=np.zeros((17,31,4),np.uint8)
    art[2:-3,2:-4]=[95,217,55,211]
    art[7:12,8:12]=0
    image.write_bytes(png_bytes(art,'srgb'))
    assets={'logo':str(image)}
    base=pixel('ground',[.05,.1,.95,.91],'#292929')
    group=layer('group','group',blend='passThrough',opacity=.28,maskEnabled=True,maskBase=0,
                maskFeather=10,maskStrokes=[dict(uv=True,rect=[.10,.1,.7,.72],opacity=.87,value=1)])
    rgb=pixel('base',[.14,.16,.65,.72],'#28578b',parentId='group')
    clipped=pixel('clip',[.08,.12,.75,.61],'#df10ce',parentId='group',clipped=True,opacity=.02)
    tone=pixel('tone',[.15,.15,.87,.66],'#d98a42',blendIf=dict(source=[0,0,255,255],backdrop=[110,130,255,255]))
    fine=pixel('fine',[.499,.33,.501,.71],'#face67')
    moved=pixel('moved',[.52,.48,.62,.58],'#a758e3')
    for offset in [[-.327815223,-.056875095],[.025859375,-.009507344],[.077733408,-.050698981],
                   [-.013102266,-.059551184],[.005803984,-.013627692],[-.028389883,.049216722],
                   [.029241484,-.092909347],[-.013102266,.052746613]]:
        moved['strokes'].append(dict(transformUV=dict(rect=[0,0,1,1],pivot=[.5,.5],offset=offset,
                                     scale=[1,1],angle=0,interpolation='linear')))
    faded=pixel('too-faint',[.04,.04,.08,.08],'#ffffff')
    faded['strokes'][0]['opacity']=1/255
    drawn=layer('drawn','pixel',strokes=[dict(uv=True,radius=.013,hardness=.8,opacity=.75,
              color='#bddf99',erase=False,flow=.17,spacing=.14,stamps=[[.68,.32,.7],[.73,.38,.9]],
              clip=[.63,.28,.8,.45],polygon=[[.63,.29],[.69,.28],[.8,.45],[.67,.44]])])
    shape=layer('outline','shape',x=.38,y=.44,scale=.31,rotation=22,stretch=[.7,1],
                shape=dict(kind='ellipse',width=1043,height=660,stroke=None,strokeWidth=0,cornerRadius=0,fill='#d53533'),
                styles=dict(outline=dict(enabled=True,color='#678abc',width=20,position='outside')))
    placed=layer('placed','image',asset='logo',x=.73,y=.62,scale=.26,rotation=28,stretch=[.93,1])
    blur=layer('blur','adjustment',opacity=.81,adjustment=dict(type='gaussianBlur',radius=19))
    stacks=[([base,group,rgb,clipped,tone,drawn,fine,placed,shape,faded],256),
            ([base,group,rgb,clipped,tone,drawn,fine,placed,shape,faded],1024),
            ([base,group,rgb,clipped,blur,tone,drawn,fine,placed,shape,faded],256)]
    rng=np.random.default_rng(41)
    points=[[.5,.62],[.74,.64],[.7,.61],[.76,.58],[.68,.34],[.18,.3],[.22,.69],[.07,.07],[1,1]]
    points+=rng.uniform(.1,.9,(13,2)).tolist()
    worker=subprocess.Popen([sys.argv[1],'image-preview-worker'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
    request=0
    def native(doc,size,probe):
        global request
        request+=1
        config=dict(imageDocumentId='art',paint=dict(imageDocuments={'art':doc}),assets=assets,
                    liveResolution=size,imageLayoutProbe=probe)
        payload=dict(id=request,config=dict(command='image-preview',input=config))
        worker.stdin.write(json.dumps(payload).encode()+bytes([10]))
        worker.stdin.flush()
        identifier,length=struct.unpack('<QI',worker.stdout.read(12))
        reply=worker.stdout.read(length&0x3fffffff)
        assert identifier==request and length>>30==0,reply.decode()
        return json.loads(reply)
    for layers,size in stacks:
        doc=dict(width=4096,height=4096,colorSpace='srgb',layers=layers)
        for point in points:
            probe=dict(point=point)
            assert native(doc,size,probe)==layout_probe(doc,assets,size,probe),(size,point)
        if size==256:
            probe=dict(layerIds=['placed','outline'])
            assert native(doc,size,probe)==layout_probe(doc,assets,size,probe)
            bounds=native(doc,size,dict(layerIds=['fine','too-faint','drawn']))['bounds']
            assert bounds['too-faint'] is None
            assert bounds['fine'][0]<.5<bounds['fine'][2]
            assert 0 < bounds['fine'][2]-bounds['fine'][0] <= 10/4096
            assert bounds['drawn'] is not None
    moved_doc=dict(width=4096,height=4096,colorSpace='srgb',layers=[moved])
    config=dict(imageDocumentId='art',paint=dict(imageDocuments={'art':moved_doc}),assets={},
                liveResolution=4096)
    rgba=subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(config).encode())
    rows,cols=np.nonzero(np.frombuffer(rgba,np.uint8).reshape(4096,4096,4)[:,:,3])
    expected=np.array([cols.min(),rows.min(),cols.max()+1,rows.max()+1])/4096
    actual=native(moved_doc,256,dict(layerIds=['moved']))['bounds']['moved']
    assert np.array_equal(actual,expected),(actual,expected)
    worker.stdin.close()
    assert worker.wait()==0
`,photoTool],{cwd:new URL('..',import.meta.url)});
});

test('backdrop opacity planes keep blend order and sample native pixels after cropping',()=>{
  const shape=(id,x,blend,parentId)=>({id,kind:'shape',x,y:.5,rotation:0,scale:id==='base'?1:.1,stretch:[1,1],
    visible:true,opacity:id==='base'?0:.75,maskEnabled:false,blend,parentId,
    shape:{kind:'rectangle',width:1024,height:1024,fill:'#377c51',stroke:null,strokeWidth:0,cornerRadius:0}});
  const image={width:4096,height:4096,colorSpace:'srgb',layers:[
    shape('base',.5,'normal'),{id:'group',kind:'group',blend:'passThrough',visible:true,opacity:1},
    shape('inside',.31,'normal','group'),
    {id:'invert',kind:'adjustment',parentId:'group',visible:true,opacity:.6,maskEnabled:false,blend:'normal',adjustment:{type:'invert'}},
    shape('blend',.53,'overlay'),
    {id:'masked',kind:'adjustment',visible:true,opacity:.71,maskEnabled:true,maskBase:0,maskFeather:8,
      maskStrokes:[{uv:true,rect:[.23,.6,.62,.73],value:1,opacity:.37}],blend:'normal',adjustment:{type:'invert'}},
    {id:'empty',kind:'adjustment',visible:true,opacity:.43,maskEnabled:true,maskBase:0,maskStrokes:[],
      blend:'normal',adjustment:{type:'invert'}},
    shape('title',.73,'normal')
  ]};
  const plan=imageOpacityPlan(image,'base');
  assert.deepEqual(plan.planes.map(plane=>plane.mode),['normal','invert','overlay','invert','invert','normal']);
  assert.deepEqual(plan.planes.map(plane=>plane.ids),[['inside'],['invert'],['blend'],['masked'],['empty'],['title']]);
  assert.equal(imageOpacityPlan({...image,frame:[1,1,4095,4095]},'base'),null);
  assert.equal(imageOpacityPlan({...image,layers:image.layers.map(layer=>layer.id==='group'?
    {...layer,styles:{outline:{enabled:true}}}:layer)},'base'),null);
  assert.equal(imageOpacityPlan({...image,layers:[...image.layers,{...shape('clip',.5,'normal'),clipped:true}]},'base'),null);
  const additional=Array.from({length:3},(_,i)=>shape('screen-'+i,.5,'screen'));
  assert.equal(imageOpacityPlan({...image,layers:[...image.layers,...additional.slice(0,2)]},'base').planes.length,8);
  assert.equal(imageOpacityPlan({...image,layers:[...image.layers,...additional]},'base'),null);
  plan.planes[0].bounds=[.26,.45,.36,.55];
  execFileSync(pythonExecutable(),['-B','-c',`
import json,struct,subprocess,sys
from io import BytesIO
from pathlib import Path
import numpy as np
from PIL import Image
from tests.python_reference.image_documents import composite_document,opacity_preview
document,plan=json.load(sys.stdin)
raw=opacity_preview(document,{},plan['planes'])
if Path(sys.argv[1]).is_file():
    config=dict(imageDocumentId='work',paint=dict(imageDocuments={'work':document}),
                assets={},liveResolution=4096,imageOpacityPlanes=plan['planes'])
    native=subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(config).encode())
    assert native==raw
length,=struct.unpack_from('<I',raw)
entries=json.loads(raw[4:4+length])
assert entries[1]=={'opacity':.6}
assert entries[4] is None and len(entries)==6
entry=entries[0]
x,y,w,h=entry['box']
assert w<420 and h<420 and x>1000 and y>1800
offset=4+length
images={}
for i,entry in enumerate(entries):
    if entry and 'box' in entry:
        end=offset+entry['length']
        with Image.open(BytesIO(raw[offset:end])) as image:
            images[i]=np.asarray(image)
        offset=end
assert offset==len(raw)
isolated={**document,'layers':[{**document['layers'][2],'parentId':None}]}
source=composite_document(isolated,{})
assert np.array_equal(images[0],source[y:y+h,x:x+w])
mask=composite_document(document,{},inspect_mask='masked')[:,:,0]
rows,cols=np.where(mask>0)
x,y,w,h=entries[3]['box']
assert [x,y,x+w,y+h]==[cols.min(),rows.min(),cols.max()+1,rows.max()+1]
assert np.array_equal(images[3],mask[y:y+h,x:x+w])
assert images[3].ndim==2 and 0<images[3].max()<255 and len(np.unique(images[3]))>20
`,photoTool],{input:JSON.stringify([image,plan]),cwd:new URL('..',import.meta.url)});
});

test('native contiguous mask respects four-way connectivity across dense, sparse and strided inputs',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_raster_tools import connected_area
from tests.python_reference.paint_kernel import connected_area_kernel

if connected_area_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

diagonal=np.eye(8,dtype=bool)
assert connected_area(diagonal,0,0).sum()==1
comb=np.ones((315,511),dtype=bool)
comb[1:,:][:,1::2]=False
comb[-2:,-2:]=True
assert connected_area(comb,0,0).sum()==comb.sum()
large=np.zeros((4096,4096),dtype=bool)
large[33:3700,57:3500]=True
large[40:3600:2,800:2750]=False
large[3800:3900,3900:4000]=True
rng=np.random.default_rng(404)
cases=[(diagonal,3,3),(comb,314,0),(comb.T,4,16),(comb[::-2,::-2],25,9),
       (large,2000,512),(large,0,0),(large,3899,3999),(np.ones((1,512),bool),0,511)]
for height,width in [(1,15),(30,1),(19,51),(101,91)]:
    for density in [.2,.5,.8]:
        matching=rng.random((height,width))<density
        cases.extend((matching,int(row),int(col)) for row,col in rng.integers([0,0],[height,width],(10,2)))
for matching,row,col in cases:
    with patch('tests.python_reference.image_raster_tools.connected_area_kernel',return_value=None):
        expected=connected_area(matching,row,col)
    np.testing.assert_array_equal(connected_area(matching,row,col),expected)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run contiguous mask parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native bucket matches working-space colors and respects soft selection boundaries',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
import numpy as np
from tests.python_reference.image_color_spaces import PROFILE_FILES
from tests.python_reference.image_documents import ImageSurface
from tests.python_reference.image_raster_tools import flood_layer
from tests.python_reference.paint_kernel import bucket_fill_kernel
from tests.color_transfer_reference import srgb_quantization_reference
from tests.selection_reference import flood_matches,flood_samples

fill=bucket_fill_kernel()
if fill is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(53077)
size=79
bounds=(7,75,4,73)
affected=np.flatnonzero(rng.random(size*size)>.16).astype(np.int32)
alpha=rng.random(len(affected),dtype=np.float32)
alpha[::13]=0
premult=rng.uniform(-.011,1.04,(len(affected),3)).astype(np.float32)*alpha[:,None]
_,edges=srgb_quantization_reference()
for band,values in enumerate((np.nextafter(edges[:-1],np.float32(0)),edges[:-1],np.nextafter(edges[:-1],np.float32(1)))):
    start=band*len(values)
    alpha[start:start+len(values)]=1
    premult[start:start+len(values)]=values[:,None]
window=(affected//size>=7)&(affected//size<75)&(affected%size>=4)&(affected%size<73)
seeds=[affected[window][50],affected[window][275],affected[window][-190],
       np.setdiff1d(np.arange(7,75)[:,None]*size+np.arange(4,73),affected)[0]]
for space in ('linear',*PROFILE_FILES):
    for seed,tolerance in zip(seeds,(0,1,13,27)):
        row,column=divmod(int(seed),size)
        matching=flood_matches(affected,alpha,premult,size,bounds,int(seed),tolerance,space)
        expected=flood_samples(matching,None,False,size,7,4,row-7,column-4,.43,False)
        result=fill(affected.astype(np.int64),np.repeat(alpha,2)[::2],premult,size,bounds,
                    row,column,tolerance,space,None,False,.43,False)
        for actual,wanted in zip(result,expected):
            assert actual.tobytes()==wanted.tobytes()

surface=ImageSurface(size,{})
surface._selection_bounds=lambda *_:bounds
surface._paint_strokes=lambda samples,*_:samples[0][1:]
coverage=np.full((68,69),137,dtype=np.uint8)
coverage[:,32]=0
surface._selection_bytes=lambda *_:coverage
paint={'color':(alpha,premult)}
for contiguous in (False,True):
    stroke=dict(opacity=.37,coverage='soft',flood=dict(point=[(10+.5)/size,1-(20+.5)/size],
        tolerance=255,contiguous=contiguous))
    matching=flood_matches(affected,alpha,premult,size,bounds,20*size+10,255,'display-p3')
    old=flood_samples(matching,coverage,True,size,7,4,13,6,.37,contiguous)
    result=flood_layer(surface,affected,paint,stroke,None,'display-p3')
    for actual,expected in zip(result,old):
        assert actual.tobytes()==expected.tobytes()
    ids,weights=result
    assert len(ids)==68*(32 if contiguous else 68)
    assert np.all(weights==np.float32(np.float32(.37)*(137/255)))

matching=np.ones((9,17),dtype=bool)
hard=np.eye(9,17,dtype=bool)
soft=np.arange(9*19,dtype=np.uint8).reshape(9,19)[::-1,2:]
for mask,weighted in ((None,False),(hard,False),(soft,True)):
    for contiguous in (False,True):
        for y,x in ((0,0),(8,16)):
            args=(mask,weighted,81,13,22,y,x,.479,contiguous)
            expected=flood_samples(matching.copy(),*args)
            ids,weights=fill((),None,None,81,(13,22,22,39),13+y,22+x,0,'srgb',mask,weighted,.479,contiguous)
            for actual,reference in zip((ids,weights),expected):
                assert actual.tobytes()==reference.tobytes()
            if mask is hard and contiguous:
                assert len(ids)==(1 if (y,x)==(0,0) else 0)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare bucket matches');
  else assert.equal(outcome.trim(),'native');
});

test('native layer coverage preserves clipping, feathered ancestor masks, merge modes and cropped edges',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
import json
import numpy as np
from PIL import Image
from tests.python_reference.paint_kernel import drawing_mask_kernel,raster_selection_kernel

_,alpha,mask=raster_selection_kernel()
_,dense=drawing_mask_kernel()
size=207
rng=np.random.default_rng(1935)
front=rng.random((size,size,4),dtype=np.float32)
base=rng.random(front.shape,dtype=np.float32)
front[:5,:,3]=0
front[9,:,3]=np.float32(1/510)
base[:,:18,3]=0
masks=[rng.random((size,size),dtype=np.float32) for _ in range(2)]
densities=[.83,.69]
descriptors=[dense(m.ravel()).set_density(d) for m,d in zip(masks,densities)]
weights=[1-np.float32(d)*(1-m[::-1]) for m,d in zip(masks,densities)]
groups=[dict(visible=True,opacity=.73,maskEnabled=True),dict(visible=True,opacity=.61,maskEnabled=True)]
frame=[380.25,572.5,2290.8,3021.7]
x,y,w,h=frame
l,t,r,b=[min(size,max(0,int(np.ceil(v*size/4096-.5)))) for v in (x,y,x+w,y+h)]
rect=[.28,.33,.94,.77]
lo,top,hi,bot=[int(np.ceil(v*size-.5)) for v in rect]
old=np.zeros((size,size),np.uint8)
old[top:bot,lo:hi]=255

def pixels(data):
    end=4+int.from_bytes(data[:4],'big')
    meta=json.loads(data[4:end])
    if meta is None:
        assert end==len(data)
        return np.zeros((size,size),np.uint8)
    out=np.asarray(Image.open(BytesIO(data[end:])))
    ys,xs=np.nonzero(out)
    assert meta['rect']==[xs.min()/size,ys.min()/size,(xs.max()+1)/size,(ys.max()+1)/size]
    assert meta['outline']['path']
    return out

def expected(values,op):
    values=np.rint(np.clip(values,0,1)*255).astype(np.uint8)
    if op=='add': values=np.maximum(old,values)
    if op=='subtract': values=np.minimum(old,255-values)
    if op=='intersect': values=np.minimum(old,values)
    values[:t]=values[b:]=0
    values[:,:l]=values[:,r:]=0
    return values

for operation in ('replace','add','subtract','intersect'):
    opts=dict(source='visibleAlpha',operation=operation,previous=dict(rect=rect))
    for clipped,ancestors in ((True,groups),(False,groups),(False,[]),(True,[dict(groups[0],visible=False)])):
        renders=[]
        loads=[]
        def draw(second,dest):
            renders.append(second)
            dest[:]=(base if second else front).reshape(-1,4)
        def load(i):
            loads.append(i)
            return descriptors[i]
        values=front[::-1,:,3].copy()
        if clipped:
            values*=base[::-1,:,3]
        hidden=not all(g['visible'] for g in ancestors)
        if hidden:
            values[:]=0
        else:
            for group,coverage in zip(ancestors,weights):
                values*=group['opacity']
                values*=coverage
        data=alpha(size,frame,opts,{},clipped,ancestors,draw,load)
        np.testing.assert_array_equal(pixels(data),expected(values,operation))
        assert renders==([] if hidden else [False,True] if clipped else [False])
        assert loads==([] if hidden else list(range(len(ancestors))))
    opts['source']='mask'
    np.testing.assert_array_equal(pixels(mask(size,frame,opts,{},True,descriptors[0])),expected(weights[0],operation))
    np.testing.assert_array_equal(pixels(mask(size,frame,opts,{},True,None)),expected(np.ones((size,size)),operation))
    np.testing.assert_array_equal(pixels(mask(size,frame,opts,{},False,None)),expected(np.zeros((size,size)),operation))

def failed(*args):
    raise LookupError('selection callback failure')
with np.testing.assert_raises_regex(LookupError,'selection callback failure'):
    alpha(size,frame,dict(source='alpha',operation='replace'),{},False,[],failed,None)
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
});

test('native color selection preserves clipped wand connectivity and soft alpha bytes',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
from unittest.mock import patch
from PIL import Image
import numpy as np
from tests.python_reference.image_documents import image_selection_sample
from tests.python_reference.image_raster_tools import connected_area
from tests.python_reference.paint_kernel import color_selection_kernel, raster_selection_kernel

native=color_selection_kernel()
if native is None or raster_selection_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

# All pairs of RGB distance and source alpha, and all accepted fuzziness values.
raster=np.zeros((256,256,4),dtype=np.uint8)
distance=np.arange(256)
raster[:,:,0]=distance[:,None]
raster[:,:,3]=distance
for tolerance in range(256):
    weight=np.maximum(0,1-distance/tolerance) if tolerance else distance==0
    expected=np.rint(weight[:,None]*raster[:,:,3]).astype(np.uint8)
    np.testing.assert_array_equal(native(raster,255,0,(0,0,256,256),tolerance,True,False),expected)
assert not native(raster,0,0,(0,0,256,256),255,True,False).any()

# The two orange islands only connect via a bridge outside the canvas frame.
# Green/blue agree in RGB, but the center sample in the right island differs
# in alpha and must respect the wand's tolerance.
raster=np.zeros((16,16,4),dtype=np.uint8)
raster[1,3:13]=[200,90,25,220]
raster[1:8,3:5]=[200,90,25,220]
raster[1:8,11:13]=[200,90,25,220]
raster[4,11]=[200,90,25,120]
raster[10,10]=[195,90,25,180]
raster=raster[::-1].copy()[::-1]
document={'frame':[0,512,4096,3584]}
def sample(source,x,y,tolerance,contiguous=False,reference=False):
    if reference:
        seed=raster[y,x]
        distance=np.abs(raster.astype(np.int16)-seed)
        if source=='colorRange':
            distance=distance[:,:,:3].max(axis=2)
            weight=np.maximum(0,1-distance/tolerance) if tolerance else distance==0
            coverage=np.rint(weight*raster[:,:,3]).astype(np.uint8) if seed[3] else np.zeros((16,16),np.uint8)
        else:
            matching=distance.max(axis=2)<=tolerance
            matching[:2]=False
            coverage=(connected_area(matching,y,x) if contiguous else matching).astype(np.uint8)*255
        coverage[:2]=0
        return coverage
    options=dict(source=source,operation='replace',point=[(x+.5)/16,(y+.5)/16],tolerance=tolerance,
                 contiguous=contiguous)
    with patch('tests.python_reference.image_documents.composite_document',return_value=raster):
        data=image_selection_sample(document,{},options,16)
    offset=4+int.from_bytes(data[:4],'big')
    return np.asarray(Image.open(BytesIO(data[offset:]))) if offset<len(data) else np.zeros((16,16),np.uint8)

for source,x,y,contiguous in [('wand',3,4,True),('wand',3,4,False),('wand',8,1,True),
                              ('colorRange',3,4,False),('colorRange',0,0,False)]:
    for tolerance in [0,10,100,255]:
        np.testing.assert_array_equal(sample(source,x,y,tolerance,contiguous),
                                      sample(source,x,y,tolerance,contiguous,True))
cropped=sample('wand',3,4,10,True)
assert cropped[4,3]==255 and cropped[4,12]==0 and not cropped[:2].any()
global_wand=sample('wand',3,4,10)
assert global_wand[4,12]==255 and global_wand[4,11]==0
soft=sample('colorRange',3,4,10)
assert soft[4,11]==120 and soft[10,10]==90
raster=raster[:,::-1].copy()[:,::-1]
np.testing.assert_array_equal(sample('colorRange',3,4,10),soft)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run color selection parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('the Rust worker samples 4K color, alpha, masks and guided edges with legacy coverage',
     {skip:!existsSync(photoTool)},()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import json,subprocess,sys
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
from tests.python_reference.image_documents import png_bytes
from tests.python_reference.paint_worker import live_pixels

with TemporaryDirectory() as folder:
    file=Path(folder)/'边缘 原稿.png'
    y,x=np.mgrid[:256,:320]
    amount=np.clip((x-143+5*np.cos(y/20))/27,0,1)
    rgb=np.array([27,68,109])+(np.array([217,151,60])-np.array([27,68,109]))*amount[:,:,None]
    alpha=np.where((y<8)|(y>247),0,np.where((y<97)&(x>200),152,255))
    file.write_bytes(png_bytes(np.dstack((rgb,alpha)).astype(np.uint8),'srgb'))
    original=dict(id='placed',kind='image',asset='art',visible=True,opacity=1,blend='normal',
                  maskEnabled=False,x=.5,y=.5,rotation=0,scale=.75,stretch=[1,1])
    base=dict(id='clip-base',kind='pixel',visible=True,opacity=.61,blend='normal',maskEnabled=False,
              strokes=[dict(uv=True,rect=[.2,.3,.6,.72],opacity=.74,color='#c69aff',erase=False)])
    mask=dict(id='group',visible=True,opacity=.81,maskEnabled=True,maskDensity=.83,maskBase=.37,maskFeather=14,
              maskStrokes=[dict(uv=True,rect=[.23,.35,.61,.64],opacity=.78,value=.94)])
    doc=dict(width=2010,height=1700,frame=[618.5,951.25,2811.5,2230.5],colorSpace='srgb',layers=[original])
    config=dict(imageDocumentId='art',assets={'art':str(file)},liveResolution=4096)
    previous=dict(rect=[.5,.25,.86,.75])
    cases=[
        (doc,dict(source='wand',point=[.27,.46],tolerance=12,contiguous=True,operation='replace')),
        (doc,dict(source='colorRange',point=[.56,.51],tolerance=85,operation='subtract',previous=previous)),
        (doc,dict(source='alpha',operation='add',previous=previous)),
        (doc,dict(source='visibleAlpha',operation='intersect',previous=previous,
                  alphaInput=dict(base=[base],ancestors=[mask]))),
        ({**doc,'layers':[mask]},dict(source='mask',maskId='group',operation='replace')),
        (doc,dict(source='refine',operation='localEdge',previous=previous,
                  edge=dict(layerId='placed',points=[[.49,.44],[.50,.5],[.51,.58]],radius=115,amount=38,
                            foreground=[.70,.52],background=[.30,.53]))),
    ]
    for document,selection in cases:
        job=dict(config,paint=dict(imageDocuments={'art':document}),imageSelectionSample=selection)
        expected=live_pixels(job)
        native=subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(job).encode())
        assert native==expected,selection['source']
        assert len(native)>8,selection['source']
`,photoTool],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
});

test('native selection expansion and contraction preserve soft coverage at artwork and canvas edges',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_documents import grow_selection, composite_document
from tests.python_reference.image_color_spaces import decode
from tests.python_reference.paint_kernel import selection_morphology_kernel
from tests import selection_reference as reference
from tests.blend_reference import composite_tile as reference_blend
from tests.style_reference import styled_tiles as reference_styles

if selection_morphology_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(718)
wide=np.zeros((82,769),np.uint8)
wide[:4,:23]=rng.integers(1,223,(4,23))
wide[-19:,-22:]=rng.integers(1,223,(19,22))
center=np.zeros_like(wide)
center[12:33,92:632]=rng.integers(0,256,(21,540))
fixtures=[wide,wide[::-1],wide[:,::-2],center,np.zeros_like(wide),
          np.full((33,535),89,np.uint8),rng.integers(0,256,(39,535),dtype=np.uint8),
          np.array([[0,97,153,0,65]],np.uint8),np.array([[0],[97],[153]],np.uint8)]
for mask in fixtures:
    for radius in [0,1,2,7,12,24,81,256,900]:
        for expand in [True,False]:
            expected=reference.grow_selection(mask,radius,expand)
            actual=grow_selection(mask,radius,expand)
            np.testing.assert_array_equal(actual,expected)
single=np.zeros((5,5),np.uint8)
single[0,0]=183
expected=np.zeros_like(single)
expected[:2,:2]=183
np.testing.assert_array_equal(grow_selection(single,1,True),expected)
assert not grow_selection(single,1,False).any()

# An editable layer style uses fractional coverage from the neighboring
# integer radii. The rest of its alpha pipeline must see the same masks.
layers=[dict(id='ink',kind='pixel',opacity=.8,blend='normal',visible=True,maskEnabled=False,
             strokes=[dict(uv=True,rect=[.2,.2,.68,.63],color='#975a24',opacity=.66,erase=False)],
             styles=dict(outline=dict(enabled=True,color='#f4d58d',width=25.5,
                                      position='center',opacity=72)))]
document=dict(colorSpace='srgb',layers=layers)
def reference_layer(result,buffer,surface,layer,space,clipped,group_base,pick):
    color=lambda ink:decode(np.array(list(bytes.fromhex(ink[1:])),np.float32)/255,space)
    assert not (clipped or group_base or pick)
    for ids,pixels in reference_styles(buffer,surface,layer['styles'],color):
        reference_blend(result,ids,pixels,layer['opacity'],layer['blend'])
with patch('tests.python_reference.image_documents.composite_styled_layer',side_effect=reference_layer):
    expected=composite_document(document,{},512)
np.testing.assert_array_equal(composite_document(document,{},512),expected)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run mask morphology parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native Gaussian passes preserve float pixels for strided masks and premultiplied color',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_filters import blur_gaussian, gaussian_box
from tests.python_reference.paint_kernel import gaussian_blur_kernel
from tests import selection_reference as reference

if gaussian_blur_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(902)
for shape in [(1,19,1),(29,1,4),(3,2,1),(79,123,1),(71,257,4)]:
    pixels=rng.random(shape,dtype=np.float32)
    pixels[pixels<.34]=0
    if shape[-1]==4:
        pixels[:,:,:3]*=pixels[:,:,3:]
    for radius in [0,.125,5.5,32.5,108]:
        box=gaussian_box(radius)
        assert box==reference.gaussian_box(radius)
        expected=pixels.copy()
        reference.blur_gaussian(expected,*box)
        actual=pixels.copy()
        blur_gaussian(actual,*box)
        np.testing.assert_array_equal(actual,expected)
        strided=np.repeat(pixels,2,axis=1)[:,::2]
        blur_gaussian(strided,*box)
        np.testing.assert_array_equal(strided,expected)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run Gaussian parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native layer blending preserves alpha, clipping and masked pixel values',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import composite_tile
from tests.python_reference.paint_kernel import composite_tile_kernel
from tests.blend_reference import composite_tile as reference

if composite_tile_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(3758)
back=rng.random((7091,4),dtype=np.float32)
ink=rng.random((4097,4),dtype=np.float32)
for layer in (back,ink):
    layer[layer<.23]=0
    layer[layer>.9]=1
    layer[:,:3]*=layer[:,3:]
mask=rng.random((len(ink)*2,1),dtype=np.float32)[::2]
ids=np.sort(rng.choice(len(back),len(ink),replace=False))
for selection in (ids.astype(np.int32),ids):
    expected=back.copy()
    actual=back.copy()
    for strength in (1,.42,mask,0,.97,mask):
        reference(expected,selection,ink,strength,'normal')
        composite_tile(actual,selection,ink,strength,'normal')
        np.testing.assert_array_equal(actual,expected)
    untouched=np.setdiff1d(np.arange(len(back)),selection)
    np.testing.assert_array_equal(actual[untouched],back[untouched])

for style in [dict(mode='multiply'),dict(mode='screen'),dict(mode='overlay'),
              dict(mode='overlay',clipped=True),dict(mode='normal',clipped=True),
              dict(mode='normal',blend_if={'source':[32,50,140,177],'backdrop':[0,0,255,255]})]:
    expected=back.copy()
    reference(expected,ids,ink,mask,**style)
    actual=back.copy()
    composite_tile(actual,ids,ink,mask,**style)
    np.testing.assert_array_equal(actual,expected)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run source-over parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native pixel union and lookup preserve sorted IDs and full 4K stroke replay',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_documents import composite_document
from tests.python_reference.paint_kernel import paint_replay_kernel,pixel_lower_bounds_kernel,pixel_union_kernel
from tests.python_reference.paint_surface import Surface,paint_pixel_indices,unique_paint_pixels
from tests.paint_replay_reference import clear_paint_reference,mask_reference,replay_reference,transform_paint_reference

if not all(k() for k in (pixel_lower_bounds_kernel,pixel_union_kernel,paint_replay_kernel)):
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(522)
for size in (0,1,3,128,22311):
    table=np.sort(rng.integers(50,18000,size,dtype=np.int32))
    query=np.concatenate((np.array([-1,50,18000],np.int32),table[::-1],table,table[::5]))
    np.testing.assert_array_equal(paint_pixel_indices(table,query),np.searchsorted(table,query))
parts=[rng.integers(0,4096*4096,170000,dtype=np.int32) for _ in range(4)]
parts.append(parts[0])
np.testing.assert_array_equal(unique_paint_pixels(parts,4096*4096),np.unique(np.concatenate(parts)))

surface=object.__new__(Surface)
surface.allowed=np.ones(16384,bool)
target=np.array([3,19,32,97,104],np.int32)
base={'color':(rng.random(len(target),dtype=np.float32),
               rng.random((len(target),3),dtype=np.float32))}
def clone(paint):
    return {name:(alpha.copy(),values.copy()) for name,(alpha,values) in paint.items()}
def ink(text):
    return np.float64(list(bytes.fromhex(text[1:])))/255

def sample(ids,dtype,*,lock=False,erase=False,enabled=None):
    options=dict(values=dict(color='#619634',normal='#8ae2ff',roughness=.41273,metallic=.1),
                 channels=enabled or dict(color=True,normal=True,roughness=True,metallic=False),
                 preserveAlpha=lock,erase=erase)
    # Exercise reversed or non-contiguous weights and IDs on the FFI boundary.
    return options,ids,rng.random(len(ids)*2).astype(dtype)[::-2]

ids=rng.permutation(np.arange(2048,dtype=np.int32))
batch=[sample(target[::-1],np.float64,lock=True,erase=True),
       sample(ids[::2],np.float32),sample(ids[1::2],np.float64),
       sample(target,np.float32,erase=True),sample(np.arange(15500,15507,dtype=np.int32),np.float64,lock=True)]
channels=dict(color=True,normal=True,roughness=True)
expected=replay_reference(surface,batch,channels,ink,target,clone(base))
actual=surface._paint_strokes(batch,channels,ink,target,clone(base))
assert not actual[0].flags.writeable
np.testing.assert_array_equal(actual[0],expected[0])
assert list(actual[1])==list(expected[1])
for name in actual[1]:
    for a,b in zip(actual[1][name],expected[1][name]):
        np.testing.assert_array_equal(a,b)
held=actual[0]
next_ids,next_paint=surface._paint_strokes(batch[:1],channels,ink,*actual)
assert next_ids is held and next_paint is actual[1]
assert np.all(next_ids<2048),'Lock Alpha must not expand the painted area'

cases=[
    dict(uv=True,rect=[.1,.1,.8,.7],color='#734a29',opacity=.91,erase=False),
    dict(uv=True,rect=[.25,.11,.9,.9],color='#843ca7',opacity=.35,erase=False),
    dict(uv=True,rect=[.02,.4,.55,.99],color='#000000',opacity=.21,erase=True),
    dict(uv=True,rect=[.05,.6,.54,.86],color='#1998cd',opacity=.6,preserveAlpha=True,erase=False),
    dict(clearUV=[.3,.42,.51,.65],feather=8.5),
    dict(transformUV=dict(rect=[.21,.32,.54,.66],offset=[.107,-.15],
                           scale=[.66,1.13],angle=21,interpolation='linear')),
]
mask=[dict(uv=True,rect=[.18,.1,.76,.85],opacity=.58,value=0),
      dict(uv=True,rect=[.24,.52,.93,.9],opacity=.48,value=1)]
doc=dict(colorSpace='srgb',layers=[dict(id='work',kind='pixel',visible=True,opacity=.83,blend='normal',
    strokes=cases,maskEnabled=True,maskStrokes=mask,maskBase=1,maskFeather=12.5)])
with (patch('tests.python_reference.paint_surface.pixel_lower_bounds_kernel',return_value=None),
      patch('tests.python_reference.paint_surface.pixel_union_kernel',return_value=None),
      patch.object(Surface,'mask',mask_reference),
      patch.object(Surface,'_paint_strokes',replay_reference),
      patch.object(Surface,'_clear_paint',clear_paint_reference),
      patch.object(Surface,'_transform_paint',transform_paint_reference)):
    expected=composite_document(doc,{})
np.testing.assert_array_equal(composite_document(doc,{}),expected)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run sparse replay parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native UV region rasterization preserves holes, overlapping regions and edge pixels',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from tests import uv_selection_reference as reference
import numpy as np
from tests.python_reference.image_documents import ImageSurface
from tests.python_reference.paint_kernel import native_paint_library

if not hasattr(native_paint_library(),'arachne_prepare_uv_selection_v1'):
    print('unbuilt')
    raise SystemExit(0)
flat=ImageSurface(64)
for surface in (flat,ImageSurface(64,window=(1186,2453,64))):
    raster,ox,oy=getattr(surface,'uv_window',(64,0,0))
    def uv(col,row):
        return [(ox+col)/raster,1-(oy+row)/raster]
    def rectangle(left,top,right,bottom):
        return [uv(left,top),uv(right,top),uv(right,bottom),uv(left,bottom)]
    left,top=uv(0,64)
    right,bottom=uv(64,0)
    bounds=[left,top,right,bottom]
    outer=rectangle(3.5,3.5,58.5,61.5)
    hole=rectangle(18.5,17.5,40.5,43.5)
    overlap=rectangle(28.5,22.5,52.5,48.5)
    # Include shared vertices and horizontal segments at exact texel centers.
    pinch=[uv(2.5,9.5),uv(32.5,56.5),uv(58.5,6.5),uv(61.5,56.5),
           uv(5.5,56.5),uv(5.5,56.5)]
    for shape in (dict(regions=[[outer,hole],[overlap]]),dict(polygon=pinch),
                  dict(regions=[[outer,hole[::-1]],[pinch]])):
        expected=reference.polygon(surface,bounds,shape)
        actual=surface._selection_tile(bounds,shape)
        np.testing.assert_array_equal(actual,expected)
        assert actual.any() and not actual.all()
    result=surface._selection_tile(bounds,dict(regions=[[outer,hole],[overlap]]))
    assert result[10,10] and not result[25,23] and result[25,33]
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare UV region rasterization');
  else assert.equal(outcome.trim(),'native');
});

test('native UV coverage and fills preserve clipped masks and fractional opacity',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from tests import uv_selection_reference as reference
import numpy as np
from tests.python_reference.image_documents import ImageSurface
from tests.python_reference.paint_kernel import native_paint_library

if not hasattr(native_paint_library(),'arachne_prepare_uv_selection_v1'):
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(4327)
flat=ImageSurface(83)
flat.uv_shape=(57,83)
for surface in (flat,ImageSurface(83,window=(1094,2371,83))):
    h,w=surface.uv_shape
    raster,ox,oy=getattr(surface,'uv_window',(w,0,0))
    raster_h=raster if surface.window else h
    def uv(x,y):
        return [(ox+x)/raster,1-(oy+y)/raster_h]
    def ring(left,top,right,bottom):
        return [uv(left,top),uv(right,top),uv(right,bottom),uv(left,bottom)]
    outer=ring(2.5,4.5,74.5,51.5)
    bounds=[*outer[3],*outer[1]]
    regions=[[outer,ring(13.5,15.5,45.5,39.5)],[ring(29.5,17.5,62.5,43.5)]]
    bitmap=rng.integers(0,256,(h,w),dtype=np.uint8)
    bitmap[::5]=0
    surface.selection_image='coverage.png',bitmap[::-1]
    surface.allowed=(rng.random(w*h*2)>.2)[::2]
    allowed=surface.allowed
    ids=np.arange(-w,w*(h+1),dtype=np.int32)
    shuffled=ids.astype(np.int64)[rng.permutation(len(ids))][::2]
    for shape in ({},dict(feather=96),dict(regions=regions),dict(regions=regions,feather=96),
                  dict(coverage='coverage.png'),dict(coverage='coverage.png',feather=96)):
        stroke=dict(**shape,rect=bounds,opacity=.731123)
        # Feather padding at the edge, a partial crop and a wholly outside crop.
        for rect in (bounds,[*uv(-9,h+11),*uv(45,-8)],[.98,.98,1,1]):
            assert surface._selection_bounds(rect,shape)==reference.bounds(surface,rect,shape.get('feather',0))
            if shape.get('feather'):
                np.testing.assert_array_equal(surface._feathered_selection(rect,shape),reference.tile(surface,rect,shape))
        for samples in (ids,shuffled,ids[:0],ids[:w]):
            expected=reference.weights(surface,samples,bounds,shape)
            actual=surface._selection_weights(samples,bounds,shape)
            assert actual.dtype==expected.dtype
            np.testing.assert_array_equal(actual,expected)
        for valid in (allowed,np.broadcast_to(True,(w*h,)),np.zeros(w*h,dtype=bool)):
            surface.allowed=valid
            expected=reference.stroke(surface,stroke)
            actual=surface._rect_stroke(stroke)
            for current,legacy in zip(actual,expected):
                assert current.dtype==legacy.dtype
                np.testing.assert_array_equal(current,legacy)
            assert np.all(valid[actual[0]]) and np.all(actual[0][1:]>actual[0][:-1])
            if valid is allowed and 'coverage' in shape:
                assert np.any((actual[1]>0)&(actual[1]<stroke['opacity']))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare UV coverage and fills');
  else assert.equal(outcome.trim(),'native');
});

test('native paint selection sampling matches soft coverage in cropped and non-square rasters',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import ImageSurface
from tests.python_reference.paint_kernel import paint_transform_kernel
from tests.paint_replay_reference import clear_paint_reference,paint_selection_sampling_kernel,sample_uv_paint_reference,transform_paint_reference

bind=paint_selection_sampling_kernel()
if bind is None or paint_transform_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(9401)
flat=ImageSurface(193,{})
flat.uv_shape=(121,193)
for surface in (flat,ImageSurface(192,{},(1696,1892,192))):
    h,w=surface.uv_shape
    raster_x,left,bottom=getattr(surface,'uv_window',(w,0,0))
    raster_y=raster_x if hasattr(surface,'uv_window') else h
    bounds=(w,h,raster_x,raster_y,left,bottom)
    affected=np.sort(rng.choice(w*h,10912,replace=False).astype(np.int32))
    selected=rng.random(len(affected))>.32
    coverage=rng.random(len(affected),dtype=np.float32)
    paint={}
    for channel,components in [('color',3),('roughness',1)]:
        alpha=rng.random(len(affected)*2,dtype=np.float32)[::2]
        color=rng.random((len(affected),components),dtype=np.float32)*alpha[:,None]
        paint[channel]=alpha,color
    grid=np.arange(w*h,dtype=np.int32)[::3]
    u,v=surface._texel_uv(grid)
    u+=(7.7+(v-.5)*29)/raster_x
    v+=(-8.2+(u-.5)*17)/raster_y
    order=rng.permutation(len(u))
    for weights in (None,coverage):
        sampler=bind(bounds,affected,selected,paint,weights)
        for x,y in [(u,v),(u[order],v[order]),(u[:0],v[:0])]:
            occupied,reference=sample_uv_paint_reference(surface,x,y,affected,selected,paint,weights)
            present,actual=sampler(x,y)
            np.testing.assert_array_equal(present,occupied)
            for channel in paint:
                for a,b in zip(actual[channel],reference[channel]):
                    np.testing.assert_array_equal(a,b)
        assert sampler(u,v)[0].any()

    surface.allowed=rng.random(w*h)>.17
    left,top=(left/raster_x,1-(bottom+h)/raster_y)
    right,base=(left+w/raster_x,top+h/raster_y)
    rectangle=[left+(right-left)*.11,top+(base-top)*.16,right-(right-left)*.1,base-(base-top)*.11]
    pivot=[(rectangle[0]+rectangle[2])*.5,(rectangle[1]+rectangle[3])*.5]
    l,t,r,b=rectangle
    polygon=[[l,t],[r,t],[r,b],[l,b]]
    dx,dy=(r-l)*.2,(b-t)*.2
    hole=[[l+dx,t+dy],[r-dx,t+dy],[r-dx,b-dy],[l+dx,b-dy]]
    surface.selection_image='raster-mask',rng.integers(0,256,(h,w),dtype=np.uint8)
    def original():
        return {name:(a.copy(),v.copy()) for name,(a,v) in paint.items()}
    for rect,shape in ((rectangle,{}),(rectangle,dict(regions=[[polygon,hole]])),
                       (rectangle,dict(coverage='raster-mask')),(rectangle,dict(feather=13.5)),
                       ([0,0,1,1],{}),([0,0,0,0],{})):
        clear=dict(clearUV=rect,**shape)
        expected,old=clear_paint_reference(surface,affected,original(),clear)
        actual,new=surface._clear_paint(affected,original(),clear)
        np.testing.assert_array_equal(actual,expected)
        for name in old:
            for a,b in zip(new[name],old[name]):
                np.testing.assert_array_equal(a,b)
    for interpolation in ('linear','nearest'):
        for shape,copy,scale,shift in (({},False,[1,1],[1/raster_x,0]),
                                      (dict(regions=[[polygon,hole]]),False,[.9,1.02],[4/raster_x,0]),
                                      (dict(coverage='raster-mask'),False,[.91,-1],[0,4/raster_y]),
                                      (dict(feather=13.5),True,[-1.07,.73],[8.3/raster_x,-10/raster_y]),
                                      (dict(feather=3.5),False,[.76,1.12],[2,0])):
            transform=dict(rect=rectangle,pivot=pivot,scale=scale,offset=shift,
                           angle=27.1 if shape else 0,interpolation=interpolation,copy=copy,**shape)
            expected,old=transform_paint_reference(surface,affected,original(),transform)
            actual,new=surface._transform_paint(affected,original(),transform)
            np.testing.assert_array_equal(actual,expected)
            for name in old:
                for a,b in zip(new[name],old[name]):
                    np.testing.assert_array_equal(a,b)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare selection sampling');
  else assert.equal(outcome.trim(),'native');
});

test('native working-space output matches transparent and quantized pixels for installed profiles',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_color_spaces import PROFILE_FILES,decode
from tests.python_reference.image_documents import encode_document_pixels
from tests.python_reference.paint_kernel import document_encoding_kernel
from tests.blend_reference import encode_document_reference

if document_encoding_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(1440)
samples=rng.uniform(-.1,1.2,(131159,4)).astype(np.float32)
samples[:,3]=rng.choice([0,1e-9,1/510,.28,.5,1,1.08],len(samples))
for space in ('linear',*PROFILE_FILES):
    # Test near the byte thresholds in each actual working transfer curve.
    edges=decode((np.arange(255,dtype=np.float32)+.5)/255,space)
    values=(edges.view(np.int32)[:,None]+np.arange(-16,17,dtype=np.int32)).view(np.float32).ravel()
    source=samples.copy()
    source[:len(values),:3]=np.column_stack((values,np.roll(values,9),np.roll(values,22)))
    source[:len(values),:3]*=source[:len(values),3:]
    expected=encode_document_reference(source,space)
    actual=encode_document_pixels(source,space)
    np.testing.assert_array_equal(actual,expected)
    assert not actual[source[:,3]==0].any()
    if space.startswith('gray'):
        assert np.array_equal(actual[:,0],actual[:,1]) and np.array_equal(actual[:,1],actual[:,2])
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare working-space encodings');
  else assert.equal(outcome.trim(),'native');
});

test('native sRGB bytes agree around transfer and alpha rounding boundaries',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
import numpy as np
from tests.python_reference.image_color_spaces import decode
from tests.python_reference.image_documents import encode_document_pixels
from tests.python_reference.paint_kernel import document_encoding_kernel
from tests.blend_reference import encode_document_reference
from tests.color_transfer_reference import srgb_quantization_reference

if document_encoding_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

edges=decode((np.arange(255,dtype=np.float32)+.5)/255)
neighbors=(edges.view(np.int32)[:,None]+np.arange(-24,25,dtype=np.int32)).view(np.float32).ravel()
_,boundaries=srgb_quantization_reference()
exact=boundaries[:-1]
neighbors=np.concatenate((neighbors,np.nextafter(exact,np.float32(0)),exact,np.nextafter(exact,np.float32(1))))
rng=np.random.default_rng(1002)
case=np.empty((len(neighbors)*4,4),dtype=np.float32)
for tile,alpha in zip(np.split(case,4),[1,.36,1e-9,0]):
    tile[:,:3]=np.column_stack((neighbors,np.roll(neighbors,5),rng.uniform(-.1,1.1,len(tile))))*alpha
    tile[:,3]=alpha
expected=encode_document_reference(case,'srgb')
np.testing.assert_array_equal(encode_document_pixels(case,'srgb'),expected)
assert (expected[-len(neighbors):]==0).all()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run sRGB parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native RGBA lookup and checkpoint previews keep transfer, alpha and source row order',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import numpy as np
from PIL import Image
from tests.python_reference.image_color_spaces import PROFILE_FILES,profile_bytes
from tests.python_reference.image_documents import premultiplied_rgba,raster_pixels
from tests.python_reference.paint_kernel import rgba_decoding_kernel
from tests import document_image_reference as reference

if rgba_decoding_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
colors,alphas=np.meshgrid(np.arange(256,dtype=np.uint8),np.arange(256,dtype=np.uint8))
raw=np.stack([colors,255-colors,np.roll(colors,94,axis=1),alphas],axis=-1)
for space in ['linear',*PROFILE_FILES]:
    for pixels in (raw,raw[::-1],raw[::-1,::3],raw[::-1,15:122]):
        expected=reference.premultiply(pixels,space)
        actual=premultiplied_rgba(pixels,space)
        np.testing.assert_array_equal(actual,expected)
        assert np.all(actual[pixels[:,:,3]==0]==0)

with TemporaryDirectory() as temporary:
    file=Path(temporary)/'checkpoint.png'
    Image.fromarray(raw).save(file,'PNG',icc_profile=profile_bytes('display-p3'))
    for space in ('display-p3','gray-g22','gray-linear','linear'):
        for size,window in ((256,None),(128,None),(85,None),(32,None),(128,(13,117,128))):
            expected=reference.checkpoint_pixels(file,size,space,window)
            actual=raster_pixels(file,size,space,window)
            assert actual.shape==(size*size,4)
            assert actual.tobytes()==expected.tobytes()
        with patch('PIL.Image.open',side_effect=AssertionError('used the old checkpoint decoder')):
            raster_pixels(file,128,space)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run byte decoding parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native document raster streams snapshots, placed PNGs and brush sources',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from io import BytesIO
from pathlib import Path
from struct import pack
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zlib import compress,crc32
import numpy as np
from PIL import Image,PngImagePlugin
from tests.python_reference.image_color_spaces import decode,profile_bytes
from tests.python_reference.image_documents import ImageSurface,raster_pixels,read_document_png,read_placed_image
from tests.python_reference.paint_kernel import document_raster_kernel
from tests.document_image_reference import checkpoint_pixels as reference, image_input, placed_pixels

if document_raster_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

rgba=np.random.default_rng(913).integers(0,256,(256,256,4),dtype=np.uint8)
rgba[0,:,3]=0
rgba[-1,:,3]=255
la=np.ascontiguousarray(rgba[:,:,(0,3)])

def png(pixels,profile=None,tag=None,data=None):
    target=BytesIO()
    meta=PngImagePlugin.PngInfo()
    if tag:
        meta.add(tag,data)
    Image.fromarray(pixels).save(target,'PNG',icc_profile=profile,pnginfo=meta)
    return target.getvalue()

def chunk(tag,data):
    return pack('>I',len(data))+tag+data+pack('>I',crc32(tag+data))

def add_cicp(encoded,codes):
    return encoded[:33]+chunk(b'cICP',bytes(codes))+encoded[33:]

def raw_png(samples,mode,interlaced,transparency=None):
    height,width=samples.shape[:2]
    depth=samples.dtype.itemsize*8
    header=pack('>IIBBBBB',width,height,depth,mode,0,0,interlaced)
    passes=((0,0,8,8),(4,0,8,8),(0,4,4,8),(2,0,4,4),(0,2,2,4),(1,0,2,2),(0,1,1,2)) if interlaced else ((0,0,1,1),)
    rows=b''.join(bytes([0])+row[x::dx].tobytes()
                  for x,y,dx,dy in passes if x<width for row in samples[y::dy])
    trns=chunk(b'tRNS',pack('>'+'H'*len(transparency),*transparency)) if transparency else b''
    return bytes.fromhex('89504e470d0a1a0a')+chunk(b'IHDR',header)+trns+chunk(b'IDAT',compress(rows))+chunk(b'IEND',b'')

def check_brush_source(file):
    with Image.open(file) as image:
        luma=np.asarray(image.convert('L'),dtype=np.float32)/255
        alpha=np.asarray(image.convert('RGBA').getchannel('A'),dtype=np.float32)/255
    expected_tip=alpha if (alpha<1).any() else 1-luma
    surface=ImageSurface(128,{'brush':file})
    with patch('PIL.Image.open',side_effect=AssertionError('opened a brush source with Pillow')):
        tip=surface.brush_image('brush',True)
        np.testing.assert_array_equal(tip,expected_tip)
        np.testing.assert_array_equal(surface.brush_image('brush',False),1-(1-luma)*alpha)
        assert surface.brush_image('brush',True) is tip

with TemporaryDirectory() as folder:
    file=Path(folder)/'像素快照 的副本.png'
    for encoded,space in ((png(rgba,profile_bytes('display-p3')),'display-p3'),
                          (png(la,profile_bytes('gray-linear')),'gray-linear'),
                          (png(rgba,tag=b'sRGB',data=bytes([0])),'srgb'),
                          (png(rgba,tag=b'gAMA',data=pack('>I',100000)),'srgb'),
                          (add_cicp(png(rgba,profile_bytes('srgb')),(12,13,0,1)),'display-p3')):
        file.write_bytes(encoded)
        for size,window in ((256,None),(128,None),(61,None),(85,(16,53,85)),(96,(160,160,96))):
            expected=reference(file,size,space,window)
            with patch('PIL.Image.open',side_effect=AssertionError('opened a supported snapshot with Pillow')):
                actual=raster_pixels(file,size,space,window)
            np.testing.assert_array_equal(actual,expected)
        file.write_bytes(encoded[:-32])
        with np.testing.assert_raises_regex(ValueError,'像素快照 PNG 数据损坏'):
            raster_pixels(file,64,space,(0,0,64))
        brush=ImageSurface(128,{'brush':file})
        with np.testing.assert_raises_regex(ValueError,'笔刷 PNG 数据损坏'):
            brush.brush_image('brush',True)
        assert not brush.brush_images

    file.write_bytes(png(la,profile_bytes('gray-linear')))
    for size,window in ((256,None),(128,None),(61,(15,37,124)),(79,(5,26,79))):
        expected=reference(file,size,'display-p3',window)
        with patch('PIL.Image.open',side_effect=AssertionError('opened a profiled checkpoint with Pillow')):
            np.testing.assert_array_equal(raster_pixels(file,size,'display-p3',window),expected)

    file.write_bytes(add_cicp(png(rgba),(9,16,0,1)))
    with np.testing.assert_raises_regex(ValueError,'HDR PQ'):
        raster_pixels(file,64,'srgb')
    np.testing.assert_array_equal(raster_pixels(file,64,'linear'),reference(file,64,'linear'))
    np.testing.assert_array_equal(read_placed_image(file,'display-p3',authored=True),
                                  placed_pixels(file,'display-p3',authored=True))
    # A compatible profile covers an unrecognized cICP declaration. The
    # named target still needs conversion before premultiplication.
    file.write_bytes(add_cicp(png(rgba,profile_bytes('display-p3')),(9,18,0,1)))
    for size,window in ((256,None),(41,(17,19,131))):
        np.testing.assert_array_equal(raster_pixels(file,size,'gray-g22',window),
                                      reference(file,size,'gray-g22',window))

    for separate_cover in (False,True):
        Image.fromarray(rgba).save(file,'PNG',save_all=True,default_image=separate_cover,
                                  append_images=[Image.fromarray(rgba[::-1]),Image.fromarray(rgba[:,::-1])],duration=100)
        with Image.open(file) as animated:
            assert animated.is_animated and animated.n_frames==3
            assert bool(animated.info.get('default_image'))==separate_cover
            animated.seek(1)
            assert not np.array_equal(np.asarray(animated),rgba)
        expected=reference(file,64,'srgb')
        with patch('PIL.Image.open',side_effect=AssertionError('opened the APNG poster with Pillow')):
            np.testing.assert_array_equal(raster_pixels(file,64,'srgb'),expected)
            np.testing.assert_array_equal(read_document_png(file,None,'srgb',straight=True)[0],rgba)
        check_brush_source(file)

    placed=np.ascontiguousarray(rgba[:,:103])
    gray=Image.fromarray(placed[:,:,0])
    rgb=Image.fromarray(placed[:,:,:3])
    palette=Image.fromarray(placed[:,:,0]%4)
    palette.putpalette([249,39,91,0,0,111,250,250,247,18,240,23])
    samples=[
        (Image.fromarray(placed),{},'srgb',False),
        (Image.fromarray(placed),{'icc_profile':profile_bytes('display-p3')},'display-p3',False),
        (Image.fromarray(placed),{},'display-p3',True),
        (rgb,{},'linear',False),
        (rgb,{'transparency':tuple(int(c) for c in placed[0,0,:3])},'srgb',False),
        (gray,{'transparency':int(placed[0,0,0])},'srgb',False),
        (gray.point(lambda x: 255 if x>128 else 0,mode='1'),{},'srgb',False),
        (Image.fromarray(la[:,:103]),{'icc_profile':profile_bytes('gray-linear')},'gray-linear',False),
        (palette,{'bits':2,'transparency':bytes([0,91,188])},'srgb',False),
    ]
    for image,options,space,authored in samples:
        image.save(file,**options)
        check_brush_source(file)
        expected=placed_pixels(file,space,authored=authored)
        with patch('PIL.Image.open',side_effect=AssertionError('opened a supported placed image with Pillow')):
            actual=read_placed_image(file,space,authored=authored)
        assert actual.shape==(256,103,4)
        np.testing.assert_array_equal(actual,expected)

    for depth,row in ((1,bytes([0x50])),(2,bytes([0x1b])),(4,bytes([0x01,0x2f]))):
        header=pack('>IIBBBBB',4,1,depth,0,0,0,0)
        file.write_bytes(bytes.fromhex('89504e470d0a1a0a')+chunk(b'IHDR',header)+
                         chunk(b'tRNS',pack('>H',1))+chunk(b'IDAT',compress(bytes([0])+row))+chunk(b'IEND',b''))
        check_brush_source(file)

    Image.fromarray(placed).save(file,icc_profile=profile_bytes('display-p3'))
    expected=placed_pixels(file,'srgb')
    with Image.open(file) as image:
        repair,transfer=image_input(image,'srgb')
    with patch('PIL.Image.open',side_effect=AssertionError('opened a profiled placed image with Pillow')):
        np.testing.assert_array_equal(read_placed_image(file,'srgb'),expected)
        pixels,space=read_document_png(file,None,'srgb',straight=True)
        np.testing.assert_array_equal(pixels,repair)
        assert space==transfer
        assert pixels[0,:,3].max()==0 and pixels[0,:,:3].max()>0
    file.write_bytes(file.read_bytes()[:-32])
    with np.testing.assert_raises_regex(ValueError,'置入图像 PNG 数据损坏'):
        read_placed_image(file,'display-p3')

    deep=np.random.default_rng(527).integers(0,65536,(11,11,4),dtype=np.uint16).astype('>u2')
    # Round single-channel gray across the 8-bit threshold, with exact tRNS matching.
    deep[0,:4,0]=[127,128,129,130]
    # RGB16 matches the historical alpha key on the narrowed RGB triplet.
    deep[1,0,:3]=[10,300,65500]
    deep[1,1,:3]=[0,1,255]
    deep[1,2,0]=300
    formats=[(deep[:,:,:1],0,None),(deep[:,:,:1],0,(129,)),(deep[:,:,:1],0,(300,)),
             (deep[:,:,(0,3)],4,None),(deep[:,:,:3],2,None),
             (deep[:,:,:3],2,(0,1,255)),(deep[:,:,:3],2,(10,300,65500)),
             (deep,6,None),(rgba[:11,:11],6,None)]
    for pixels,mode,key in formats:
        for interlaced in (0,1):
            file.write_bytes(raw_png(pixels[:,:9],mode,interlaced,key))
            check_brush_source(file)
            expected=placed_pixels(file,'srgb')
            with patch('PIL.Image.open',side_effect=AssertionError('opened a deep or Adam7 PNG with Pillow')):
                np.testing.assert_array_equal(read_placed_image(file,'srgb'),expected)

            file.write_bytes(raw_png(pixels,mode,interlaced,key))
            for size,window in ((11,None),(4,None),(7,(3,2,7)),(2,(3,2,7))):
                expected=reference(file,size,'linear',window)
                with patch('PIL.Image.open',side_effect=AssertionError('opened a deep or Adam7 snapshot with Pillow')):
                    np.testing.assert_array_equal(raster_pixels(file,size,'linear',window),expected)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare raster checkpoint pixels');
  else assert.equal(outcome.trim(),'native');
});

test('the native drawing preview, mask inspection and PNG export match the worker without Pillow',{skip:!existsSync(photoTool)},()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import json,subprocess,sys
sys.modules['PIL'] = None
from pathlib import Path
from struct import unpack
from tempfile import TemporaryDirectory
import numpy as np
from tests.python_reference.image_documents import png_bytes,read_placed_image
from tests.python_reference.paint_worker import live_pixels

with TemporaryDirectory() as folder:
    source=Path(folder)/'图像 素材.png'
    pixels=np.zeros((11,17,4),dtype=np.uint8)
    pixels[2:-2,3:-3]=[214,31,56,181]
    source.write_bytes(png_bytes(pixels,'srgb'))
    layer=dict(id='placed',kind='image',asset='art',visible=True,opacity=1,blend='normal',
               maskEnabled=False,x=.5,y=.5,rotation=17,scale=.035,stretch=[1,.65])
    doc=dict(width=173,height=67,colorSpace='srgb',layers=[layer])
    config=dict(imageDocumentId='art',paint={'imageDocuments':{'art':doc}},assets={'art':str(source)},
                liveResolution=1024,imageViewSize=[137,58])
    preview=np.frombuffer(live_pixels(config),dtype=np.uint8).reshape(58,137,4)
    assert preview[29,68,3]==181 and preview[:,:,3].min()==0
    exported=subprocess.check_output([sys.argv[1],'image-export'],
        input=json.dumps(dict(config,exportColorSpace='display-p3')).encode('utf-8'))
    assert unpack('>II',exported[16:24])==(137,58)
    output=source.with_name('导出 PNG.png')
    output.write_bytes(exported)
    reopened=read_placed_image(output,'display-p3')
    from tests.python_reference.image_documents import framed_composite
    expected=framed_composite(doc,config['assets'],[137,58])
    np.testing.assert_array_equal(np.round(reopened[:,:,3]*255).astype(np.uint8),expected[:,:,3])
    assert (reopened[:,:,0] > reopened[:,:,1]).any()

    detail=dict(config,liveResolution=4096)
    def native_preview(request):
        return subprocess.check_output([sys.argv[1],'image-preview'], input=json.dumps(request).encode())
    assert native_preview(detail)==bytes(live_pixels(detail))

    mask=dict(id='placed',maskBase=.27,maskDensity=.79,maskFeather=4,
              maskStrokes=[dict(uv=True,rect=[.489,.495,.51,.505],opacity=.87,value=.83)])
    mask_doc={**doc,'frame':[1951.25,2013.5,181.5,71.75],'layers':[mask]}
    inspection=dict(detail,paint={'imageDocuments':{'art':mask_doc}},imageInspectMask='placed')
    actual=native_preview(inspection)
    assert actual==bytes(live_pixels(inspection))
    pixels=np.frombuffer(actual,dtype=np.uint8).reshape(58,137,4)
    assert np.all(pixels[:,:,:3]==pixels[:,:,:1]) and np.all(pixels[:,:,3]==255)
    assert pixels[:,:,0].max()>pixels[:,:,0].min()
`,photoTool],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
});

test('native transformed mask matches authored sampling order across cropped tiles',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import ImageSurface, image_mask
from tests.python_reference.paint_kernel import document_mask_kernel

native=document_mask_kernel()
if native is None:
    print('unbuilt')
    raise SystemExit(0)

${documentMaskReference}
rng=np.random.default_rng(604)
for size,window in [(128,None),(256,(1864,1764,256))]:
    ids=np.sort(rng.choice(size*size,4200,replace=False)).astype(np.int32)
    alpha=rng.random(len(ids),dtype=np.float32)
    value=alpha*rng.random(len(ids),dtype=np.float32)
    surface=ImageSurface(size,{},window)
    grid=mask_grid(size,window)
    queries=rng.integers(0,size*size,13000,dtype=np.int64)[::-2]
    authored=(1.073,.038,0,1,-.03662,-.01851)
    coords=affine_from(*surface._texel_uv(queries),authored)
    a,b=sparse_uv((ids,alpha,value),grid,*coords)
    sample=native(grid,IDENTITY_MASK,[],[((authored,0),grid,(ids,alpha,value))],None,.62)
    np.testing.assert_array_equal(sample(queries),np.float32(.62)*(1-a)+b)
    assert sample(queries[:0]).size==0
    direct=native(grid,IDENTITY_MASK,[],[((IDENTITY_MASK,0),grid,(ids,alpha,value))],None,.62)
    mixed=np.r_[ids[::-17],ids[:5],ids[-50:][::-2],ids[:5]]
    at=np.searchsorted(ids,mixed)
    np.testing.assert_array_equal(direct(mixed),np.float32(.62)*(1-alpha[at])+value[at])

mask=[
    dict(uv=True,rect=[.23,.15,.6,.59],opacity=.54,value=0),
    dict(uv=True,rect=[.27,.22,.65,.65],opacity=.64,value=.17,maskSpace=[1,0,0,1,.023,.035]),
    dict(uv=True,rect=[.3,.26,.63,.61],opacity=.8,value=1),
]
layer=dict(maskBase=1,maskEnabled=True,maskTransform=[1,0,0,1,.02,-.04],maskStrokes=mask,
           maskFeather=12.5)
surface=ImageSurface(512)
queries=np.arange(512*512).reshape(512,512)[::4,::6].ravel()
np.testing.assert_array_equal(image_mask(layer,surface)(queries),reference_document_mask(layer,surface)(queries))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run sparse mask parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native bilinear image sampling preserves edge coverage and premultiplied samples',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_kernel import bilinear_sampling_kernel

bind=bilinear_sampling_kernel()
if bind is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(998)
for h,w in [(1,1),(31,1),(4,177),(201,97)]:
    raw=rng.random((h,w,4),dtype=np.float32)
    raw[:,:,3][raw[:,:,3]<.4]=0
    raw[:,:,:3]*=raw[:,:,3:]
    u,v=rng.uniform(-.03,1.03,(2,19017))
    x,y=np.clip(u*w-.5,0,w-1),np.clip(v*h-.5,0,h-1)
    x0,y0=x.astype(int),y.astype(int)
    x1,y1=np.minimum(x0+1,w-1),np.minimum(y0+1,h-1)
    fx,fy=(x-x0)[:,None],(y-y0)[:,None]
    expected=(raw[y0,x0]*(1-fx)+raw[y0,x1]*fx)*(1-fy)+(raw[y1,x0]*(1-fx)+raw[y1,x1]*fx)*fy
    actual,keep=bind(raw)(u,v)
    np.testing.assert_array_equal(actual,expected.astype(np.float32))
    np.testing.assert_array_equal(keep,expected[:,3]>0)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run bilinear parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native image gradients preserve premultiplied color and authored mask clip coverage',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import ImageSurface, gradient_tiles, image_mask
from tests.python_reference.paint_kernel import image_gradient_kernel
from tests.gradient_reference import gradient_tiles as reference_tiles

if image_gradient_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
${documentMaskReference}
gradient=dict(start=[.31,.47],end=[.77,.69],colors=['#26394f','#ea9872'],alpha=[.37,.81],
              clip=[.22,.17,.86,.83],polygon=[[.24,.27],[.75,.18],[.84,.71],[.65,.81],[.29,.78]],
              feather=15)
transform=[.85,.19,-.16,.78,.13,.06]
color=lambda ink:np.array([int(ink[i:i+2],16)/255 for i in (1,3,5)],dtype=np.float32)
for size,window in ((768,None),(551,(1415,1377,551))):
    surface=ImageSurface(size,{},window)
    def tiles(render,gradient,space):
        batches=list(render(surface,gradient,color,space))
        return tuple(np.concatenate(plane) for plane in zip(*batches))
    for kind,space in (('linear',None),('radial',transform)):
        source=dict(gradient,kind=kind)
        for paint in (source,{k:v for k,v in source.items() if k!='feather'},
                      {k:v for k,v in source.items() if k not in ('polygon','feather')},
                      {k:v for k,v in source.items() if k not in ('clip','polygon','feather')}):
            expected=tiles(reference_tiles,paint,space)
            ids,pixels=tiles(gradient_tiles,paint,space)
            assert len(ids)>1000
            if paint is source and window is None:
                assert len(ids)<size*size and np.any((pixels[:,3]>0)&(pixels[:,3]<.05))
            np.testing.assert_array_equal(ids,expected[0])
            np.testing.assert_array_equal(pixels,expected[1])

        source.update(colors=['#191919','#e8e8e8'])
        for mask_source in (source,{k:v for k,v in source.items() if k not in ('polygon','feather')},
                            {k:v for k,v in source.items() if k not in ('clip','polygon','feather')}):
            layer=dict(maskGradient=mask_source,maskBase=.43,maskDensity=.78,maskFeather=5)
            if space is not None:
                layer['maskTransform']=space
            ids=np.arange(size*size,dtype=np.intp)
            for feather in (0,5):
                layer['maskFeather']=feather
                actual=image_mask(layer,surface)(ids)
                assert actual.max()-actual.min()>.1
                np.testing.assert_array_equal(actual,reference_document_mask(layer,surface)(ids))
# A transformed gradient outside the authored canvas contributes no coverage.
# In a cropped preview, the old -1 sentinel could address a texel on the
# previous row and incorrectly activate a plain rectangular clip.
surface=ImageSurface(256,{},(1500,1400,256))
outside=dict(maskBase=.71,maskTransform=[1,0,0,1,2,0],
             maskGradient=dict(kind='linear',start=[.2,.34],end=[.8,.65],
                               colors=['#000000','#ffffff'],alpha=[1,1],clip=[.41,.38,.44,.48]))
for feather in (0,12):
    outside['maskFeather']=feather
    np.testing.assert_array_equal(image_mask(outside,surface)(np.array([0,17,4096,65535])),np.full(4,.71,np.float32))

print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel for gradient pixel parity');
  else assert.equal(outcome.trim(),'native');
});

test('native byte mask blur matches shifted and clipped Pillow shadows and feathered edges',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from PIL import Image,ImageFilter
from tests.python_reference.paint_kernel import byte_mask_blur_kernel

blur=byte_mask_blur_kernel()
if blur is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(7950)
for height,width in ((1,40),(33,1),(26,49),(95,117),(624,799)):
    source=rng.integers(0,256,(height,width),dtype=np.uint8)
    for offset in ((0,0),(7,-4),(-11,8),(width,0)):
        shifted=Image.new('L',(width,height))
        shifted.paste(Image.fromarray(source),offset)
        for radius in (0,.001,.3,1,1.5,7.75,19.13,74.5,128):
            expected=np.asarray(shifted.filter(ImageFilter.GaussianBlur(radius)))
            np.testing.assert_array_equal(blur(source,radius,offset),expected)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel for byte mask parity');
  else assert.equal(outcome.trim(),'native');
});

test('native layer styles match gradient, outline, shadow and clipped blend-if pixels',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import ImageSurface
from tests.python_reference.image_color_spaces import decode
from tests.python_reference.paint_kernel import composite_layer_style_kernel
from tests.blend_reference import composite_tile as reference_blend
from tests.style_reference import styled_tiles as reference

compose=composite_layer_style_kernel()
if compose is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(5642)
tone=dict(source=[17,70,183,249],backdrop=[7,52,188,255])
for size,window,space in ((768,None,'display-p3'),(576,(1190,1444,576),'gray-g22')):
    color=lambda ink:decode(np.array(list(bytes.fromhex(ink[1:])),dtype=np.float32)/255,space)
    surface=ImageSurface(size,{},window)
    source=np.zeros((size,size,4),dtype=np.float32)
    source[52:-63,21:-45]=rng.random((size-115,size-66,4),dtype=np.float32)
    source[190:250,190:264]=0
    source[:,:,:3]*=source[:,:,3:]
    buffer=source.reshape(-1,4)
    backdrop=rng.random(buffer.shape,dtype=np.float32)
    backdrop[::7,3]=0
    backdrop[:,:3]*=backdrop[:,3:]
    overlay=dict(enabled=True,color='#7e5ca3')
    gradient=dict(enabled=True,start='#261736',end='#cea665',angle=-38.25)
    shadow=dict(enabled=True,color='#100714',opacity=79,x=-9,y=11,blur=11)
    empty=np.zeros_like(buffer)
    assert compose(empty,buffer*0,size,surface.nominal_size,dict(shadow=shadow),space,1,'normal',False,None,-1,False) is None
    assert not empty.any()
    for styles in (dict(gradient=gradient,overlay=overlay),dict(overlay=overlay),dict(shadow=shadow),
                   *(dict(gradient=gradient,shadow=shadow,
                          outline=dict(enabled=True,color='#efb397',width=18.5,position=position))
                     for position in ('inside','outside','center'))):
        batches=list(reference(buffer,surface,styles,color))
        ids,pixels=(np.concatenate(plane) for plane in zip(*batches))
        assert np.any((pixels[:,3]>0)&(pixels[:,3]<.05))
        if 'shadow' in styles:
            assert np.any(buffer[ids,3]==0)
        actual=np.zeros_like(buffer)
        compose(actual,buffer,size,surface.nominal_size,styles,space,1,'normal',False,None,-1,False)
        np.testing.assert_array_equal(np.flatnonzero(actual[:,3]>0),ids)
        np.testing.assert_array_equal(actual[ids],pixels)
        sample=int(ids[np.flatnonzero(backdrop[ids,3]>0)[117]])
        transparent_sample=int(ids[np.flatnonzero(backdrop[ids,3]==0)[17]])
        for mode,clipped,gate,local,wanted in (
            ('overlay',True,tone,False,sample),
            ('multiply',True,tone,True,sample),
            ('screen',False,None,True,sample),
            ('overlay',True,tone,True,transparent_sample),
            ('normal',False,None,True,0),
        ):
            reference_target=backdrop.copy()
            subset=(ids==wanted) if local else slice(None)
            expected_hit=reference_blend(reference_target,ids[subset],pixels[subset],.64,mode,clipped,gate,space,wanted)
            actual=backdrop.copy()
            actual_hit=compose(actual,buffer,size,surface.nominal_size,styles,space,.64,mode,clipped,gate,wanted,local)
            assert actual_hit==expected_hit,(actual_hit,expected_hit,mode,space)
            np.testing.assert_array_equal(actual,reference_target)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel for layer style parity');
  else assert.equal(outcome.trim(),'native');
});

test('native selection contours and edits match byte coverage for holes, soft edges and isolated pixels',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
import sys
sys.path.insert(0,'tests')
from selection_reference import combine_selection_pixels, selection_outline, smooth_selection_pixels
from tests.python_reference.paint_kernel import selection_mask_kernels

if selection_mask_kernels() is None:
    print('unbuilt')
    raise SystemExit(0)
def reference(call,*args):
    with patch('selection_reference.selection_mask_kernels',return_value=None):
        return call(*args)
rng=np.random.default_rng(2264)
for size in (16,257,511,512,513,768,1025,4096):
    columns=np.arange(size)
    distance=np.hypot(columns[None,:]-size*.51,columns[:,None]-size*.48)
    ring=np.rint(np.clip((distance-size*.18)*.33,0,1)*np.clip((size*.36-distance)*.36,0,1)*255).astype(np.uint8)
    ring[0,0]=19
    np.testing.assert_equal(selection_outline(ring),reference(selection_outline,ring))
    if size<=1025:
        for radius in (0,1,3.75,32):
            np.testing.assert_array_equal(smooth_selection_pixels(ring.copy(),radius),
                                          reference(smooth_selection_pixels,ring.copy(),radius))
    if size in (16,513):
        other=rng.integers(0,256,ring.shape,dtype=np.uint8)
        for operation in ('add','subtract','intersect','subtractCoverage','invert'):
            candidate=None if operation=='invert' else other
            np.testing.assert_array_equal(combine_selection_pixels(ring,candidate,operation),
                                          reference(combine_selection_pixels,ring,candidate,operation))
sparse=np.zeros((4096,4096),dtype=np.uint8)
assert selection_outline(sparse) is None
sparse[1479,2392]=1
np.testing.assert_equal(selection_outline(sparse),reference(selection_outline,sparse))
checkerboard=((np.arange(512)[:,None]+np.arange(512))%2*255).astype(np.uint8)
np.testing.assert_equal(selection_outline(checkerboard),reference(selection_outline,checkerboard))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel for selection parity');
  else assert.equal(outcome.trim(),'native');
});

test('native pen path rasterization matches existing coverage across corners and strip boundaries',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
import sys
sys.path.insert(0,'tests')
from selection_reference import path_selection
from tests.python_reference.paint_kernel import path_selection_kernel

if path_selection_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
for side in (129,513,4096):
    strip=128/side
    points=[
        [[0,0],[1,0],[1,1],[0,1]],
        [[.17,.88],[.9,.77]],
        [[-.12,.11],[.5,.45],[1.15,.22],[.71,.82],[.28,.86],[.71,.15]],
        [[.19,.3],[.19,.3],[.65,.3],[.91,.3],[.41,.8],[.28,.77],[.19,.3]],
        [[.5,.31/side],[.68,strip-.23/side],[.85,strip+.37/side],
         [.72,2*strip+.41/side],[.29,2*strip-.31/side],[.05,strip+.29/side]]
    ]
    for vertices in points:
        for feather in (0,7.25):
            with patch('selection_reference.path_selection_kernel',return_value=None):
                expected=path_selection(vertices,side,feather)
            np.testing.assert_array_equal(path_selection(vertices,side,feather),expected)
    assert np.any((expected>0)&(expected<255))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel for pen path parity');
  else assert.equal(outcome.trim(),'native');
});

test('native nine-point and perspective tiles match reference pixels across deformed and clipped edges',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import ImageSurface, shape_tiles, warped_layer_tiles
from tests.warp_reference import warped_image_tiles as reference_tiles, warped_shape_tiles
from tests.python_reference.paint_kernel import image_warp_tiles_kernel

if image_warp_tiles_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(6941)
raw=rng.random((194,315,4),dtype=np.float32)
raw[19:55,78:211,3]=0
raw[:,:,3]*=np.clip((np.arange(315)-4)/28,0,1)
raw[:,:,:3]*=raw[:,:,3:]
quad=[[.09,.04],[.93,.09],[1,.93],[-.02,.98]]
mesh=[quad[0],[.48,.027],quad[1],[.05,.49],[.43,.63],[.96,.51],quad[3],[.49,1.033],quad[2]]
for mode,points in [('perspective',quad),('mesh',mesh)]:
    layer=dict(x=.48,y=.55,scale=.74,stretch=(-1.17,.74),rotation=19.7,
               warp=dict(mode=mode,points=points))
    for surface in (ImageSurface(1024),ImageSurface(615,{},(1300,1670,615))):
        def sample(render):
            tiles=list(render(surface,layer,raw))
            return tuple(np.concatenate(plane) for plane in zip(*tiles))
        expected=sample(reference_tiles)
        ids,pixels=sample(warped_layer_tiles)
        assert len(ids)>1000 and np.all(np.diff(ids)>0)
        assert np.any((pixels[:,3]>0)&(pixels[:,3]<.07))
        np.testing.assert_array_equal(ids,expected[0])
        np.testing.assert_array_equal(pixels,expected[1])

    def color(ink):
        return np.array([int(ink[i:i+2],16)/255 for i in (1,3,5)],np.float32)
    for kind in ('rectangle','ellipse'):
        layer['shape']=dict(kind=kind,width=587,height=499,cornerRadius=77,
                            fill='#325a6f',stroke='#d98731',strokeWidth=8.5)
        surface=ImageSurface(861,{},(235,1270,861))
        before=tuple(np.concatenate(plane) for plane in zip(*warped_shape_tiles(surface,layer,color)))
        after=tuple(np.concatenate(plane) for plane in zip(*shape_tiles(surface,layer,color)))
        assert len(after[0])>1000 and np.any((after[1][:,3]>0)&(after[1][:,3]<1))
        for a,b in zip(before,after):
            np.testing.assert_array_equal(a,b)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run planar warp parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native clone stages original and frozen layer pixels before writing overlapping targets',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from unittest.mock import Mock,patch
import numpy as np
from tests.python_reference.image_documents import ImageSurface
from tests.python_reference.image_raster_tools import clone_layer
from tests.python_reference.paint_kernel import clone_staging_kernel,clone_writeback_kernel,expand_sparse_paint_kernel
from tests.paint_replay_reference import reindex_paint
from tests.repair_reference import clone_layer_reference

apply=clone_writeback_kernel()
if apply is None or clone_staging_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(7649)
side=480
surface=ImageSurface(side,{},(908,1267,side))
grid=np.arange(side*side,dtype=np.int32)
affected=grid[(grid%13!=0)&(grid//side<402)]
alpha=rng.random(len(affected),dtype=np.float32)
alpha[::7]=0
premult=rng.random((len(affected),3),dtype=np.float32)*alpha[:,None]
rough=rng.random((len(affected),1),dtype=np.float32)*alpha[:,None]
targets=grid[(grid//side>=54)&(grid//side<444)&(grid%side<447)]
brush=np.linspace(.1,.9,len(targets),dtype=np.float32)
surface.stroke=lambda stroke:(targets,brush)
def fresh():
    return {'color':(alpha.copy(),premult.copy()),'roughness':(alpha.copy(),rough.copy())}
def must_apply(*args):
    assert apply(*args), 'native writeback rejected clone buffers'
    return True
frozen=np.zeros((side*side,4),dtype=np.float32)
frozen[affected,:3],frozen[affected,3]=premult,alpha
frozen_surface=ImageSurface(side)
frozen_surface.stroke=surface.stroke
for clone_surface,source in ((surface,None),(frozen_surface,frozen)):
    for preserve in (False,True):
        stroke={'clone':{'offset':[-.003,17.25/4096]},'preserveAlpha':preserve}
        with patch('tests.repair_reference.clone_sampling_kernel',return_value=None):
            old,expected=clone_layer_reference(clone_surface,affected,fresh(),stroke,source)
        write=Mock(side_effect=must_apply)
        with (patch.object(clone_surface,'_texel_uv',side_effect=AssertionError('built Python coordinates')),
              patch('tests.python_reference.image_raster_tools.clone_writeback_kernel',return_value=write)):
            new,actual=clone_layer(clone_surface,affected,fresh(),stroke,source)
        assert write.call_count==1
        assert new.tobytes()==old.tobytes()
        for name in actual:
            for result,reference in zip(actual[name],expected[name]):
                assert result.tobytes()==reference.tobytes()
        if preserve:
            np.testing.assert_array_equal(new,affected)
            np.testing.assert_array_equal(actual['color'][0],alpha)
        else:
            assert len(new)>len(affected)
expand=expand_sparse_paint_kernel()
source=fresh()
same_ids,same=expand(affected,source,affected[12:80:2])
assert same_ids is affected and same is source
extra=np.array([grid[-1],grid[-1],43,42,0,1,grid[-3]],dtype=np.int64)
ids,planes=expand(affected,source,extra)
old,expected=reindex_paint(affected,source,np.union1d(affected,extra).astype(np.int32))
np.testing.assert_array_equal(ids,old)
for channel in planes:
    for actual,wanted in zip(planes[channel],expected[channel]):
        assert actual.tobytes()==wanted.tobytes()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare current-layer clone pixels');
  else assert.equal(outcome.trim(),'native');
});

test('native clone and repair snapshots match transparent edges, flipped rows and soft alpha',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from types import SimpleNamespace
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_color_spaces import decode
from tests.repair_reference import clone_sampling_kernel,sample_clone_source,sample_repair_source

if clone_sampling_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(1203)
for height,width in [(1,1),(113,239)]:
    packed=rng.integers(0,256,(height,width+8,4),dtype=np.uint8)[::-1,4:4+width]
    packed[:,:,3][packed[:,:,3]<47]=0
    table=decode(np.arange(256,dtype=np.float32)/255,'display-p3')
    raw=packed.astype(np.float32)/255
    raw[:,:,:3]=table[packed[:,:,:3]]*raw[:,:,3:]
    source=raw[::-1].reshape(-1,4)
    u,v=rng.uniform(-.1,1.1,(2,13000))
    u[:8],v[:8]=[-.1,0,1,1.1,0,1,.5,.5],[.5,.5,.5,.5,0,1,-.1,1.1]
    cases=[(sample_clone_source,(SimpleNamespace(uv_shape=(height,width)),source,u,v)),
           (sample_repair_source,((packed,'display-p3'),u,v))]
    for sampler,args in cases:
        with patch('tests.repair_reference.clone_sampling_kernel',return_value=None):
            expected=sampler(*args)
        with patch('tests.repair_reference.sample_bilinear',side_effect=AssertionError('used Python sampler')):
            actual=sampler(*args)
        for result,reference in zip(actual,expected):
            assert result.tobytes()==reference.tobytes()
        if width>1:
            assert not actual[0][[0,3,6,7]].any()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run clone and repair parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native healing tone keeps the Python correction precision and transparent edges',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from unittest.mock import patch
import numpy as np
from tests.repair_reference import heal_tone_kernel,healing_inputs

if heal_tone_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(2119)
source=rng.integers(0,256,(83,119,4),dtype=np.uint8)[::-1,7:104]
backdrop=rng.integers(0,256,(69,149,4),dtype=np.uint8)[:,8:131]
source[:,:,3]=np.maximum(32,source[:,:,3])
backdrop[:,:,3]=np.maximum(32,backdrop[:,:,3])
u,v=rng.uniform(-.05,1.05,(2,19034))
u[:4],v[:4]=[0,0,1,1],[0,1,0,1]
inputs=(source,'display-p3')
target=(backdrop,'adobe-rgb')
for offset,stamps,color_dtype in [((.07,-.13),[(.46,.52),(.53,.48)],np.float32),
                                ((-.4,.12),[(.025,.07)],np.float64)]:
    stroke=dict(radius=.04,stamps=stamps,clone=dict(kind='heal',offset=offset))
    with patch('tests.repair_reference.heal_tone_kernel',return_value=None):
        reference=healing_inputs(None,stroke,inputs,target)(u[::2],v[::2])
    heal=healing_inputs(None,stroke,inputs,target)
    with patch('tests.repair_reference.sample_repair_source',side_effect=AssertionError('used Python healing')):
        alpha,color=heal(u[::2],v[::2])
    assert color.dtype==color_dtype and alpha.dtype==np.float32
    assert np.any(alpha==0) and np.any((alpha>0)&(alpha<1))
    for actual,expected in zip((alpha,color),reference):
        assert actual.tobytes()==expected.tobytes()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare healing tone pixels');
  else assert.equal(outcome.trim(),'native');
});

test('native repair stages healing and spot strokes with exact coverage and alpha lock',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_documents import ImageSurface
from tests.python_reference.image_raster_tools import clone_layer
from tests.python_reference.paint_kernel import clone_writeback_kernel,repair_staging_kernel
from tests.repair_reference import clone_layer_reference

if repair_staging_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

side=121
rng=np.random.default_rng(7891)
source=rng.integers(0,256,(side,side,4),dtype=np.uint8)
source[:16,:,3]=0
source[26:34,:,3]=np.arange(8,dtype=np.uint8)[:,None]*17
space='gray-g22'
backdrop=np.roll(source,6,axis=1).copy()
y,x=np.indices((side,side))
interior=(x-60)**2+(y-60)**2<11**2
transparent_ring=backdrop.copy()
transparent_ring[~interior,3]=0
targets=np.flatnonzero(((x-59)**2+(y-58)**2<22**2)&(x>43)).astype(np.int32)
footprint=np.flatnonzero((x-59)**2+(y-58)**2<22**2).astype(np.int32)
coverage=np.linspace(.03,.81,len(targets),dtype=np.float32)
ids=targets[targets%7<4]
alpha=np.linspace(.1,.87,len(ids),dtype=np.float32)
rgb=alpha[:,None]*rng.random((len(ids),3),dtype=np.float32)
surface=ImageSurface(side)
surface.stroke=lambda stroke:(targets,coverage) if 'coverage' in stroke else (footprint,None)
current_write=clone_writeback_kernel()
stamps=[[.495+i*.00003,.501-i*.00002] for i in range(257)]

for kind,base,precision in (('heal',backdrop,np.float32),('heal',transparent_ring,np.float64),('spot',backdrop,np.float32)):
    for lock in (False,True):
        stroke=dict(clone=dict(kind=kind,offset=(-.075,.04)),radius=.14,stamps=stamps,coverage='selection',preserveAlpha=lock)
        def paint():return {'color':(alpha.copy(),rgb.copy())}
        expected_ids,expected=clone_layer_reference(surface,ids,paint(),stroke,(source,space),backdrop=(base,space))
        precisions=[]
        def write(affected,a,premult,targets,opacity,color,preserve):
            precisions.append(color.dtype)
            assert current_write(affected,a,premult,targets,opacity,color,preserve)
            return True
        with patch('tests.python_reference.image_raster_tools.clone_writeback_kernel',return_value=write):
            actual_ids,actual=clone_layer(surface,ids,paint(),stroke,(source,space),backdrop=(base,space))
        assert precisions==[precision],(kind,precisions)
        np.testing.assert_array_equal(actual_ids,expected_ids)
        for a,b in zip(actual['color'],expected['color']):
            np.testing.assert_array_equal(a,b)
        if lock:np.testing.assert_array_equal(actual['color'][0],alpha)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare complete repair strokes');
  else assert.equal(outcome.trim(),'native');
});

test('native spot repair keeps visible samples, transparent gaps and axis priority',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from types import SimpleNamespace
from unittest.mock import patch
import numpy as np
from tests.repair_reference import healing_inputs,spot_repair_kernel

if spot_repair_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(6021)
space='display-p3'
u,v=rng.uniform(-.025,1.025,(2,18000))
u[:5],v[:5]=[0,1,0,1,.5],[0,0,1,1,.5]
pixels=rng.integers(0,256,(73,121,4),dtype=np.uint8)[::-1,3:118]
pixels[::5,:,3]=25
ids=np.flatnonzero(rng.random((47,101))<.55)
def compare(pixels,space,shape,ids,radius,u,v):
    surface=SimpleNamespace(uv_shape=shape,stroke=lambda _:(ids,None))
    stroke=dict(radius=radius,clone=dict(kind='spot'))
    source=(pixels,space)
    with patch('tests.repair_reference.spot_repair_kernel',return_value=None):
        reference=healing_inputs(surface,stroke,source,source)(u,v)
    with patch('tests.repair_reference.sample_repair_source',side_effect=AssertionError('used Python spot repair')):
        actual=healing_inputs(surface,stroke,source,source)(u,v)
    for result,expected in zip(actual,reference):
        assert result.tobytes()==expected.tobytes()
    return actual

for radius in (1.4/101,.031,.0625):
    alpha,color=compare(pixels,space,(47,101),ids,radius,u[::2],v[::2])
    assert np.any(alpha>0) and np.any(alpha==0)
    assert not color[alpha==0].any()
alpha,color=compare(pixels,space,(47,101),np.arange(47*101),.03,u,v)
assert not alpha.any() and not color.any()

# Both axes have the minimum score. Horizontal red wins over vertical green.
tie=np.zeros((11,11,4),dtype=np.uint8)
tie[5,[3,7]]=(255,0,0,255)
tie[[3,7],5]=(0,255,0,255)
tie[5,5,3]=100
alpha,color=compare(tie,space,(11,11),[60],2/11,np.array([.5]),np.array([.5]))
np.testing.assert_array_equal(color[0],[alpha[0],0,0])
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare spot repair pixels');
  else assert.equal(outcome.trim(),'native');
});

const bundledAffine=(process.platform==='darwin'&&process.arch==='arm64')||
  (process.platform==='win32'&&process.arch==='x64');

test('native affine tiles and dense transforms preserve transparent edges, crops and single-pixel reads',{
  skip:!bundledAffine
},t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
import numpy as np
from tests.python_reference.image_documents import ImageSurface, image_pixels, placed_image_tiles
from tests.python_reference.paint_kernel import affine_sampling_kernel
from tests.document_image_reference import affine_pixels,image_affine

sample=affine_sampling_kernel()
if sample is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(373)
# A center that lies on the source edge distinguishes the runtime's fused
# coordinate arithmetic even when a source has only one column.
raw=rng.random((5,1,4),dtype=np.float32)
raw[1:3,:,3]=0
edge=(.74,.7,-3.68,0,1,0)
edge_alpha=sample(raw,(5,1),edge)[4,3]
assert edge_alpha==(0 if sys.platform=='darwin' else raw[0,0,3])
for affine in ((.74,-.1,-.4,.02,.94,-.4), (1,0,-.5,0,1,-.5),
               (-1,0,5.5,0,-1,6.5), (1,0,40,0,1,0), edge):
    expected=affine_pixels(raw,(27,21),affine)
    np.testing.assert_array_equal(sample(raw,(27,21),affine),expected)
    spans=[(start,min(4,21-start)) for start in range(0,21,4)]
    bands=[sample(raw,(27,21),affine,start,rows) for start,rows in spans]
    np.testing.assert_array_equal(np.concatenate(bands),expected)
    sparse=[sample(raw,(27,21),affine,start,rows,occupied=True) for start,rows in spans]
    ids=np.flatnonzero(expected[:,3]>0)
    np.testing.assert_array_equal(np.concatenate([band[0] for band in sparse]),ids)
    np.testing.assert_array_equal(np.concatenate([band[1] for band in sparse]),expected[ids])

raw=rng.random((91,231,4),dtype=np.float32)
raw[:,:,3][raw[:,:,3]<.4]=0
raw[:,:,:3]*=raw[:,:,3:]
layer=dict(x=.66,y=.29,rotation=-17.5,scale=.49,stretch=(-1.2,.77))
def previous(size,point=None,window=None):
    extent=(size,size)
    left,top=0,0
    a,b,c,d,e,f=image_affine(layer,raw.shape[1],raw.shape[0],4096 if window else size)
    if window:
        left,top,width,*height=window
        extent=(width,height[0] if height else width)
    if point is not None:
        row,column=divmod(point,size)
        y=size-1-row
        c,f=c+a*column+b*y,f+d*column+e*y
        extent=(1,1)
    return affine_pixels(raw,extent,(a,b,c+a*left+b*top,d,e,f+d*left+e*top))

for point,window in [(None,None),(None,(2650,1153,107,71)),(362*512+338,None)]:
    expected=previous(512,point,window)
    actual=image_pixels(layer,{},512,'srgb',point,window,raw)
    assert np.any(actual[:,3])
    np.testing.assert_array_equal(actual,expected)
for size,window in ((512,None),(151,(2630,1120,151))):
    expected=previous(size,window=window)
    ids=np.flatnonzero(expected[:,3]>0)
    assert len(ids)>0
    tiles=list(placed_image_tiles(layer,ImageSurface(size,{},window),raw))
    np.testing.assert_array_equal(np.concatenate([tile[0] for tile in tiles]),ids)
    np.testing.assert_array_equal(np.concatenate([tile[1] for tile in tiles]),expected[ids])

window=(2630,1120,151)
point=32*151+17
np.testing.assert_array_equal(image_pixels(layer,{},151,'srgb',point,window,raw),previous(151,point,window))
raw=raw[::-1,::2]
cases=[
    (dict(x=.0001,y=.11,rotation=88.8,scale=.41,stretch=(1.2,-1.75)),None),
    (dict(x=.51,y=.6,rotation=180,scale=.61,stretch=(-.7,1.75)),None),
    (dict(x=.18,y=.999,rotation=-23.7,scale=.13,stretch=(-.3,-1.25)),None),
    (dict(x=1.2,y=.99,rotation=0,scale=.08,stretch=(.5,.75)),None),
    (dict(x=.66,y=.29,rotation=101.3,scale=.06,stretch=(1.2,-.77)),(2650,1130,83)),
    (dict(x=.66,y=.29,rotation=101.3,scale=.06,stretch=(1.2,-.77)),(0,0,83)),
]
for layer,window in cases:
    side=83 if window else 207
    wanted=previous(side,window=window)
    occupied=np.flatnonzero(wanted[:,3]>0)
    tiles=list(placed_image_tiles(layer,ImageSurface(side,{},window),raw))
    if len(occupied):
        np.testing.assert_array_equal(np.concatenate([tile[0] for tile in tiles]),occupied)
        np.testing.assert_array_equal(np.concatenate([tile[1] for tile in tiles]),wanted[occupied])
    else:
        assert not tiles
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run affine parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('native selection transforms retain byte coverage at feathered and clipped edges',{
  skip:!bundledAffine
},t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import sys
import numpy as np
from PIL import Image
from tests.python_reference.paint_kernel import affine_mask_kernel

sample=affine_mask_kernel()
if sample is None:
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(95)
feathered=np.zeros((84,121),dtype=np.uint8)
feathered[12:55,32:114]=rng.integers(0,256,(43,82),dtype=np.uint8)
feathered[24:38,58:78]=255
edge=(.74,.7,-3.68,0,1,0)
edge_mask=np.full((1,1),173,dtype=np.uint8)
assert sample(edge_mask,(5,1),edge)[0,4]==(0 if sys.platform=='darwin' else 173)
for mask in (feathered,feathered[:,::-1],feathered[:1,:],
             rng.integers(0,256,(31,1),dtype=np.uint8),
             rng.integers(0,256,(1,47),dtype=np.uint8),edge_mask):
    for affine in ((1,0,0,0,1,0), (1,0,-.5,0,1,-.5),
                   (.83,-.27,21.45,.38,1.42,-35.13),
                   (-.97,.35,99.25,-.36,-1.1,91.12),
                   (.99,1,0,1,-.99,0), (1,0,200,0,1,0), edge):
        expected=np.asarray(Image.fromarray(mask).transform(
            (91,105),Image.Transform.AFFINE,affine,Image.Resampling.BILINEAR))
        np.testing.assert_array_equal(sample(mask,(91,105),affine),expected)
        if mask is feathered and affine[0]==.83:
            assert (0<expected).any() and ((expected>0)&(expected<255)).any()

# A coverage tile can be a strided slice of an authored PNG or the flipped
# view of a feathered mask. Clamp at the canvas boundary only.
backing=rng.integers(1,256,(28,30),dtype=np.uint8)
tile=backing[22:3:-1,5:28]
for x,y in ((0,0),(11,9),(68-23,61-19)):
    full=np.zeros((61,68),dtype=np.uint8)
    full[y:y+19,x:x+23]=tile
    for affine in ((1,0,-.75,0,1,-.75),(.83,-.27,7.45,.38,1.12,-10.13),
                   (-1,0,68.25,0,-1,61.25),edge):
        expected=np.asarray(Image.fromarray(full).transform(
            (68,61),Image.Transform.AFFINE,affine,Image.Resampling.BILINEAR))
        np.testing.assert_array_equal(sample(tile,(68,61),affine,origin=(x,y),canvas=(68,61)),expected)
assert not sample(tile[:0],(68,61),edge,origin=(8,11),canvas=(68,61)).any()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to test selection transform coverage');
  else assert.equal(outcome.trim(),'native');
});

test('native document framing preserves fractional and clamped crop pixels, transfer and PNG metadata',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from io import BytesIO
import numpy as np
from PIL import Image
from tests.python_reference.image_color_spaces import PROFILE_FILES
from tests.python_reference.image_documents import encode_document_pixels, framed_pixels, png_bytes
from tests.python_reference.paint_kernel import framed_document_kernel
from tests.document_image_reference import png_bytes as previous_png

plan,finish=framed_document_kernel()
side=147
rng=np.random.default_rng(375)
linear=rng.random((side,side,4),dtype=np.float32)
linear[:,:,:3]*=linear[:,:,3:]
linear[8::3,8::2]=0
linear[::13,::9,3]=1/510
source=linear.reshape(-1,4)

def reference(pixels,doc,target,window):
    x,y,w,h=doc['frame']
    factor=1 if window else side/4096
    ox,oy=window[:2] if window else (0,0)
    box=(max(0,x*factor-ox),max(0,y*factor-oy),
         min(side,(x+w)*factor-ox),min(side,(y+h)*factor-oy))
    if all(float(value).is_integer() for value in box):
        left,top,right,bottom=map(int,box)
        working=pixels[top:bottom,left:right]
        if working.shape[:2]==target[::-1]:
            return working
        return np.asarray(Image.fromarray(working).resize(target,Image.Resampling.BICUBIC))
    return np.asarray(Image.fromarray(pixels).resize(target,Image.Resampling.BICUBIC,box=box))

grid=4096/side
for space in ('linear',*PROFILE_FILES):
    byte_grid=encode_document_pixels(source,space).reshape(side,side,4)[::-1]
    for box,target,window in (
        ((0,0,4096,4096),(side,side),None),
        ((0,0,4096,4096),(123,37),None),
        ((grid*10,grid*10,grid*49,grid*73),(51,61),None),
        ((309.25,1224.5,2630.25,2110.125),(65,82),None),
        ((4001,3950,82,105),(82,105),(3949,3949,side)),
        ((3920,3943,112,67),(123,35),(3949,3949,side)),
        ((3971.5,3987.25,47.5,69.25),(135,97),(3949,3949,side)),
    ):
        doc=dict(width=target[0],height=target[1],frame=box)
        expected=reference(byte_grid,doc,target,window)
        np.testing.assert_array_equal(framed_pixels(byte_grid,doc,window=window),expected)
        layout=plan((side,side),target,box,window=window)
        np.testing.assert_array_equal(finish(source,side,layout,space),expected)
        encoded=finish(source,side,layout,space,True)
        assert encoded==png_bytes(expected,space)
        output_space={'srgb':'display-p3','display-p3':'gray-g22','gray-g22':'srgb','acescg':'adobe-rgb'}.get(space)
        if output_space:
            encoded=finish(source,side,layout,space,True,output_space)
            with Image.open(BytesIO(encoded)) as actual, Image.open(BytesIO(previous_png(expected,space,output_space))) as prior:
                assert actual.mode==prior.mode and actual.info==prior.info
                np.testing.assert_array_equal(np.asarray(actual),np.asarray(prior))
                np.testing.assert_array_equal(np.asarray(actual)[...,-1],expected[...,3])
layout=plan((side,side),(103,29),(0,0,4096,4096),limit=42)
assert tuple(layout.target)==(42,12)
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
});

test('native document PNG retains straight alpha, scanline order and export color metadata',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from io import BytesIO
import numpy as np
from PIL import Image
from tests.python_reference.image_documents import png_bytes
from tests.python_reference.paint_kernel import document_png_kernels
from tests.document_image_reference import png_bytes as previous_png

if document_png_kernels() is None:
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(941)
raw=rng.integers(0,256,(37,118,4),dtype=np.uint8)
raw[0,:,3]=0
raw[-1,:,3]=255
for pixels in (raw,raw[::-1,11:95],raw[::3,::-2]):
    for working,export in ((None,None),('srgb',None),('linear',None),('display-p3',None),
                           ('gray-linear',None),('srgb','display-p3'),('display-p3','gray-g22')):
        actual=png_bytes(pixels,working,export)
        expected=previous_png(pixels,working,export)
        with Image.open(BytesIO(actual)) as new, Image.open(BytesIO(expected)) as previous:
            assert new.info==previous.info and new.mode==previous.mode
            np.testing.assert_array_equal(np.asarray(new),np.asarray(previous))
            np.testing.assert_array_equal(np.asarray(new)[:,:,-1],pixels[:,:,3])
for pixels in (raw[:,:,1],raw[:,:,:2],raw[:,:,:3]):
    with Image.open(BytesIO(png_bytes(pixels))) as saved:
        np.testing.assert_array_equal(np.asarray(saved),pixels)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare document PNGs');
  else assert.equal(outcome.trim(),'native');
});

test('clipboard PNG crops masked rows with exact alpha and working-space metadata',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
import json,subprocess,sys
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
from PIL import Image
from tests.python_reference.image_documents import ImageSurface, clipboard_png, png_bytes
from tests.python_reference.paint_kernel import document_png_kernels
from tests.python_reference.paint_worker import live_pixels
from tests import uv_selection_reference as reference

if document_png_kernels() is None:
    print('unbuilt')
    raise SystemExit(0)
size=64
rgba=np.random.default_rng(642).integers(0,256,(size,size,4),dtype=np.uint8)[::-1]
rgba[::3,:,3]=0
outer=[(.12,.08),(.87,.09),(.92,.74),(.16,.92)]
hole=[(.32,.22),(.61,.22),(.61,.58),(.32,.58)]
rect=(.1,.05,.94,.93)
with TemporaryDirectory() as folder:
    file=Path(folder)/'coverage.png'
    gray=np.zeros((4096,4096),dtype=np.uint8)
    gray[600:3400,450:3600]=241
    gray[900:1800,2100:2800]=124
    gray[1800:2330,800:1550]=0
    Image.fromarray(gray).save(file)
    surface=ImageSurface(size)
    surface.selection_image='coverage',np.asarray(
        Image.fromarray(gray).resize((size,size),Image.Resampling.BOX))[::-1]
    cases=[({},"srgb"),(dict(regions=[[outer,hole]]),"gray-g22"),
           (dict(regions=[[outer,hole]],feather=128),"display-p3"),(dict(coverage='coverage'),"linear"),
           (dict(coverage='coverage',feather=256),"gray-linear")]
    for mask,space in cases:
        y0,y1,x0,x1=reference.bounds(surface,rect,mask.get('feather',0))
        expected=rgba[size-y1:size-y0,x0:x1].copy()
        if mask:
            cover=reference.tile(surface,rect,mask)[::-1]
            if cover.dtype==np.bool_:
                expected[~cover]=0
            else:
                expected[:,:,3]=(expected[:,:,3].astype(np.uint16)*cover+127)//255
                expected[expected[:,:,3]==0]=0
        encoded=clipboard_png(rgba,dict(rect=rect,**mask),space,{'coverage':file})
        # The ordinary PNG encoder independently serializes the expected crop.
        assert encoded==png_bytes(expected,space)
        with Image.open(BytesIO(encoded)) as image:
            assert image.size==(x1-x0,y1-y0)
            np.testing.assert_array_equal(np.asarray(image)[...,-1],expected[:,:,3])
        if Path(sys.argv[1]).is_file():
            doc=dict(width=1738,height=901,colorSpace=space,layers=[
                dict(id='band',kind='shape',visible=True,opacity=.71,blend='normal',
                     x=.53,y=.48,scale=1,stretch=[1,1],
                     shape=dict(kind='rectangle',width=3279,height=2770,fill='#659ac1',cornerRadius=0,
                                stroke=None,strokeWidth=0),rotation=11,
                     maskEnabled=True,maskBase=.83,maskFeather=9.3,
                     maskStrokes=[dict(rect=[.34,.42,.65,.61],uv=True,opacity=.84,value=.12)])
            ])
            for bounds in (rect,(.32,.31,.59,.67)):
                config=dict(imageDocumentId='work',paint=dict(imageDocuments={'work':doc}),
                            assets={'coverage':str(file)},liveResolution=4096,
                            clipboardRegion=dict(rect=bounds,**mask))
                native=subprocess.check_output([sys.argv[1],'image-preview'],input=json.dumps(config).encode())
                assert native==live_pixels(config), (space,bounds,mask)
    empty=np.zeros_like(rgba)
    empty[:,:,:3]=127
    outside=[(.97,.97),(.99,.97),(.99,.99)]
    for source,shape in ((empty,dict(rect=rect)),(rgba,dict(rect=(.1,.1,.101,.101))),
                         (rgba,dict(rect=rect,regions=[[outside]]))):
        with np.testing.assert_raises_regex(ValueError,'选区内没有可复制的像素'):
            clipboard_png(source,shape,'srgb')
print('native')
`,photoTool],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare clipboard PNGs');
  else assert.equal(outcome.trim(),'native');
});

test('native gray PNG preserves full, cropped and resized coverage from legacy projects',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`${testReferences}
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
from PIL import Image
from tests.python_reference.image_documents import ImageSurface, png_bytes
from tests.python_reference.paint_kernel import document_png_kernels
from tests.document_image_reference import png_bytes as previous_png

native=document_png_kernels()
if native is None:
    print('unbuilt')
    raise SystemExit(0)

raw=np.zeros((4096,4096),dtype=np.uint8)
raw[1865:1924,471:1132]=np.arange(661,dtype=np.uint16).astype(np.uint8)
raw[1890:1920,780:827]=255
raw[29:621,13:942]=np.random.default_rng(281).integers(0,256,(592,929),dtype=np.uint8)
raw[-2:,-9:]=127
with TemporaryDirectory() as folder:
    file=Path(folder)/'覆盖图.png'
    legacy=previous_png(raw)
    current=png_bytes(raw)
    with Image.open(BytesIO(current)) as decoded:
        assert decoded.mode=='L' and decoded.size==(4096,4096) and not decoded.info
        np.testing.assert_array_equal(np.asarray(decoded),raw)
    for encoded in (legacy,current):
        file.write_bytes(encoded)
        np.testing.assert_array_equal(native[1](file,4096),raw)
        np.testing.assert_array_equal(native[1](file,4096,(753,1882,98,53)),raw[1882:1935,753:851])
        for side in (64,256,513,1024,1537,4095):
            expected=np.asarray(Image.fromarray(raw).resize((side,side),Image.Resampling.BOX))
            actual=native[1](file,4096,resize=side)
            np.testing.assert_array_equal(actual,expected)
        cover={'rect':(.01,.019,.83,.85),'coverage':'cover'}
        surface=ImageSurface(513,{'cover':file})
        from tests.uv_selection_reference import bounds
        y0,y1,x0,x1 = bounds(surface,cover['rect'])
        expected = np.asarray(Image.fromarray(raw).resize((513,513),Image.Resampling.BOX))[::-1][y0:y1,x0:x1]
        np.testing.assert_array_equal(surface._selection_bytes(cover['rect'],cover),expected)
        window = ImageSurface(64,{'cover':file},window=(753,1882,64))
        full_rect = (0,0,1,1)
        np.testing.assert_array_equal(window._selection_bytes(full_rect,cover),raw[1882:1946,753:817][::-1])
    file.write_bytes(current[:-15])
    with np.testing.assert_raises_regex(ValueError,'选区覆盖图格式无效'):
        native[1](file,4096,(753,1882,98,53))
    with np.testing.assert_raises_regex(ValueError,'选区覆盖图格式无效'):
        native[1](file,4096,resize=256)
    Image.new('RGB',(32,32)).save(file)
    with np.testing.assert_raises_regex(ValueError,'选区覆盖图格式无效'):
        native[1](file,32)

strided=raw[1881:1935,750:900:2]
with Image.open(BytesIO(png_bytes(strided))) as decoded:
    np.testing.assert_array_equal(np.asarray(decoded),strided)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to compare PNG coverage');
  else assert.equal(outcome.trim(),'native');
});

test('native rounded rectangles and ellipses preserve antialiasing in native resolution windows',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_documents import ImageSurface, shape_tiles
from tests.python_reference.paint_kernel import shape_kernels
from tests.warp_reference import affine_shape_tiles

if shape_kernels() is None:
    print('unbuilt')
    raise SystemExit(0)
def render(surface,layer,tiles):
    result=np.zeros((surface.uv_shape[0]**2,4),np.float32)
    for ids,pixels in tiles(surface,layer,lambda ink:np.array(ink,dtype=np.float32)):
        result[ids]=pixels
    return result

shape=dict(width=431,height=199,cornerRadius=73,stroke=(.31,.54,.18),strokeWidth=14)
for form,fill in [('rectangle',(.73,.2,.6)),('ellipse',None)]:
    layer=dict(shape=dict(shape,kind=form,fill=fill),x=.48,y=.37,
               rotation=-26.37,scale=.69,stretch=(-.87,1.32))
    for surface in (ImageSurface(768),ImageSurface(512,{},(730,1350,512))):
        expected=render(surface,layer,affine_shape_tiles)
        actual=render(surface,layer,shape_tiles)
        assert np.count_nonzero((actual[:,3]>0)&(actual[:,3]<1))>20
        np.testing.assert_array_equal(actual,expected)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run shape parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('flat rectangle compositing matches tiled source-over at fractional edges and opacity',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_documents import ImageSurface, composite_layer
from tests.python_reference.paint_kernel import shape_kernels

if shape_kernels() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(851)
color=lambda ink: np.asarray(ink,dtype=np.float32)
shape=dict(kind='rectangle',width=143,height=83,fill=(.25,.56,.43),stroke=None,strokeWidth=0,cornerRadius=0)
base=dict(kind='shape',visible=True,opacity=1,blend='normal',maskEnabled=False,
          shape=shape,x=.5173,y=.4744,rotation=0,scale=.045,stretch=[-1.27,.89])
cases=[
    (ImageSurface(197),base),
    (ImageSurface(288,{},(2025,1853,288)),dict(base,opacity=.47)),
    (ImageSurface(97),dict(base,x=.2215,y=.5,scale=.006)),
    (ImageSurface(512),dict(base,x=.5,y=np.nextafter(.5,0),scale=1,stretch=[1,1],shape=dict(shape,width=512,height=512))),
]
for surface,layer in cases:
    size=surface.uv_shape[0]
    background=rng.random((size*size,4),dtype=np.float32)
    background[:,:3]*=background[:,3:]
    reference=background.copy()
    with patch('tests.python_reference.image_documents.composite_flat_rectangle',return_value=False):
        composite_layer(reference,layer,surface,{},'srgb',color)
    actual=background.copy()
    with patch('tests.python_reference.image_documents.shape_tiles',side_effect=AssertionError('rectangle was expanded into tiles')):
        composite_layer(actual,layer,surface,{},'srgb',color)
    assert np.any(actual!=background)
    np.testing.assert_array_equal(actual,reference)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run flat rectangle parity checks');
  else assert.equal(outcome.trim(),'native');
});

test('canvas hit testing replays an opaque rectangle with integer opacity',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from tests.python_reference.image_documents import layout_probe
ink=dict(kind='pixel',id='ink',visible=True,opacity=1,blend='normal',maskEnabled=False,
         strokes=[dict(uv=True,rect=[.2,.2,.6,.6],color='#aa55dd',opacity=1,erase=False)])
document=dict(colorSpace='srgb',layers=[ink])
assert layout_probe(document,{},64,{'point':[.38,.38]})=={'hit':'ink'}
assert layout_probe(document,{},64,{'point':[.15,.38]})=={'hit':None}
`],{cwd:new URL('..',import.meta.url)});
});

test('native cropped feather matches full mask convolution for direct and translated strokes',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.image_documents import ImageSurface, image_mask
from tests.python_reference.image_filters import blur_gaussian, gaussian_box

first=dict(uv=True,rect=[.016,.36,.14,.64],opacity=.69,value=.17)
second=dict(uv=True,rect=[.021,.43,.16,.72],opacity=.48,value=1,
            maskSpace=[1,0,0,1,-.018,.031])
for size,window,dx,dy,base in [
    (4096,None,-.03571,.02917,1),(512,None,.70371,.36717,.327),
    (512,(65,1511,512),-.0013,.0197,.42),(512,None,-.8451,.115,.73),
]:
    surface=ImageSurface(size,{},window)
    layer=dict(maskEnabled=True,maskBase=base,maskTransform=[1,0,0,1,dx,dy],
               maskStrokes=[first,second])
    ids=np.arange(size*size)
    unfeathered=image_mask(layer,surface)
    reference=np.concatenate([unfeathered(block) for block in np.array_split(ids,max(1,len(ids)//131072))])
    radius=17.25
    blur_gaussian(reference.reshape(size,size,1),*gaussian_box(radius*surface.nominal_size/4096))
    cropped=image_mask(dict(layer,maskFeather=radius),surface)
    for block in np.array_split(ids,max(1,len(ids)//131072)):
        np.testing.assert_array_equal(cropped(block),reference[block])

for surface in (ImageSurface(513),ImageSurface(512,{},(0,1470,512))):
    size=surface.uv_shape[0]
    ids=np.arange(size*size)
    layer=dict(maskEnabled=True,maskBase=.49,maskStrokes=[first,dict(second,maskSpace=[1,0,0,1,0,0])])
    reference=image_mask(layer,surface)(ids)
    radius=42.6
    blur_gaussian(reference.reshape(size,size,1),*gaussian_box(radius*surface.nominal_size/4096))
    actual=image_mask(dict(layer,maskFeather=radius),surface)
    order=np.r_[ids[-97:],ids[::-5],ids[::-11]]
    np.testing.assert_array_equal(actual(order),reference[order])

surface=ImageSurface(211)
off_canvas=dict(maskEnabled=True,maskBase=.57,maskFeather=17.25,
                maskTransform=[1,0,0,1,2.,0],maskStrokes=[first,second])
np.testing.assert_array_equal(image_mask(off_canvas,surface)(np.array([0,210,211**2-1])),
                              np.full(3,.57,np.float32))
`],{cwd:new URL('..',import.meta.url)});
});

test('translated feathered rectangle replays exact coverage in native windows',t=>{
  const outcome=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.python_reference.image_documents import ImageSurface,image_mask
from tests.python_reference.paint_kernel import feathered_mask_kernels

kernels=feathered_mask_kernels()
if kernels is None:
    print('unbuilt')
    raise SystemExit

for size,window,rect,shift,authored in [
    (1024,(2104,2476,1024),[.44,.39,.615,.72],[.0441920962,.1450001253],[0,0]),
    (512,(0,1540,512),[.01,.37,.138,.58],[-.0142,.0217],[.0025,-.0312]),
    (512,None,[.16,.2,.82,.74],[.03391,-.07455],[0,0]),
]:
    surface=ImageSurface(size,{},window)
    stroke=dict(uv=True,rect=rect,opacity=.69,value=.17,maskSpace=[1,0,0,1,*authored])
    layer=dict(maskBase=.43,maskDensity=.82,maskFeather=72,maskTransform=[1,0,0,1,*shift],maskStrokes=[stroke])
    with patch('tests.python_reference.image_documents.feathered_mask_kernels',return_value=(kernels[0],lambda *args: None,kernels[2])):
        reference=image_mask(layer,surface)
    with patch('tests.python_reference.image_documents.feather_translated_mask',side_effect=AssertionError('rectangle replayed as sparse IDs')):
        actual=image_mask(layer,surface)
    for ids in np.array_split(np.arange(size*size),max(1,size*size//131072)):
        np.testing.assert_array_equal(actual(ids),reference(ids))

# A full-resolution inset cannot grow beyond the canvas when adding the halo.
assert kernels[2]((4095,4096,0,1),(-.01,.02),(.03,-.04))==(0,0,4096)
assert kernels[2]((512,4096,0,2048),(.0625,-.03125),(0,0))==(0,1663,514)
outside=dict(maskBase=.42,maskFeather=9,maskStrokes=[dict(stroke,rect=[.2,.2,.4,.4])],
             maskTransform=[1,0,0,1,2.,0])
with patch('tests.python_reference.image_documents.feather_translated_mask',side_effect=AssertionError('rasterized an off-canvas rectangle')):
    np.testing.assert_array_equal(image_mask(outside,ImageSurface(128))(np.array([0,321,16383])),
                                  np.full(3,.42,np.float32))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  if(outcome.trim()==='unbuilt')t.skip('build the native paint kernel to run translated rectangle parity checks');
  else assert.equal(outcome.trim(),'native');
});
