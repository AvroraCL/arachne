import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {renderNativeFrame} from '../native-trace.mjs';
import {renderPathTrace} from '../path-trace-render.mjs';

await using tmp=await createTestRun('m01udim-');
const sparse=process.argv.includes('--sparse');
const secondary=process.argv.includes('--uv1');
const crossing=process.argv.includes('--crossing');
const renderUdimTiles=process.argv.includes('--render-tiles')||crossing;
const split=renderUdimTiles&&!crossing;
assert.ok(!crossing||!sparse,'crossing fixture spans two adjacent tiles');
const d=await openM01Fixture(tmp.path,process.argv.slice(2).find(arg=>!arg.startsWith('--')));
const file=unpack(await fs.readFile(d.source.reviewSource));
const writerGLB=writer(file.doc,file.bin),name=d.source.material;
let count=0;
for(const m of file.doc.meshes)for(const p of m.primitives){
  if(file.doc.materials[p.material].name!==name)continue;
  const a=p.attributes,shift=count++%2;
  if(secondary)a.TEXCOORD_1=writerGLB.attribute(rows(file,a.TEXCOORD_0,'VEC2').flatMap(([u,v])=>[v,1-u]),'VEC2',5126);
  a.TEXCOORD_0=writerGLB.attribute(rows(file,a.TEXCOORD_0,'VEC2').flatMap(([u,v],index)=>
    sparse?[u+shift*9,v-50]:[u+(crossing&&count===1?index%2:shift),v]),'VEC2',5126);
}
assert.ok(count>=2);
const shell=file.doc.materials.find(m=>m.name===name);
const maps={roughness:{color:'#808080'}};
async function sampleTexture(rgb){
  const png=await sharp(Buffer.from(rgb),{raw:{width:1,height:1,channels:rgb.length}}).png().toBuffer();
  return embed(png);
}
function embed(png){
  const source=(file.doc.images??=[]).push({bufferView:writerGLB.append(png),mimeType:'image/png'})-1;
  return (file.doc.textures??=[]).push({source})-1;
}
const opacityPage=process.argv.includes('--opacity');
if(opacityPage){
  // OPAQUE ignores both the hidden source byte and factor until a mask is painted.
  shell.pbrMetallicRoughness.baseColorFactor=[1,1,1,.03];
  shell.pbrMetallicRoughness.baseColorTexture={index:await sampleTexture([255,30,45,0])};
  shell.alphaMode='OPAQUE';
  maps.alpha={color:'#bbbbbb'};
}
const aoPage=process.argv.includes('--ao');
if(aoPage){
  shell.occlusionTexture={index:await sampleTexture([0,0,0]),strength:.5};
  maps.ao={color:'#404040'};
}
if(secondary){
  assert.ok(!aoPage,'This fixture retains the original UV1 occlusion map');
  const transform='KHR_texture_transform';
  file.doc.extensionsUsed=[...new Set([...(file.doc.extensionsUsed??[]),transform])];
  shell.occlusionTexture={index:await sampleTexture([118,0,0]),strength:.4,extensions:{[transform]:{offset:[.1,.2],rotation:.3,texCoord:1}}};
}
const hdr=process.argv.includes('--hdr'),emissive='KHR_materials_emissive_strength';
if(hdr){
  file.doc.extensionsUsed=[...new Set([...(file.doc.extensionsUsed??[]),emissive])];
  shell.emissiveFactor=[1,0,0];
  (shell.extensions??={})[emissive]={emissiveStrength:4};
  maps.emission={color:'#40ffff'};
}
const normalPage=process.argv.includes('--normal');
if(normalPage){
  shell.normalTexture={index:await sampleTexture([213,128,224]),scale:0};
  maps.normal={color:'#d580e0'};
}
// A single-pixel stripe pattern disappears under nearest-neighbor halving.
const detail=Buffer.alloc(512*512*3,255);
for(let i=0;i<detail.length;i+=3)detail[i]=(i/3)%2?0:48;
const reveal=process.argv.includes('--reveal');
if(reveal){
  // A new opacity page reveals previously invisible cyan stripes. Half
  // resolution must recover R=32, not the old opaque texels alone (R=0).
  const rgba=Buffer.alloc(512*512*4);
  for(let i=0;i<512*512;i++)rgba.set([detail[i*3],255,255,i%2?255:0],4*i);
  const png=await sharp(rgba,{raw:{width:512,height:512,channels:4}}).png().toBuffer();
  shell.pbrMetallicRoughness.baseColorFactor=[1,1,1,1];
  shell.pbrMetallicRoughness.baseColorTexture={index:embed(png)};
  shell.alphaMode='BLEND';
  maps.alpha={color:'#bbbbbb'};
}
const bytes=writerGLB.finish(),input=path.join(tmp.path,'two.glb'),out=path.join(tmp.path,'atlas.glb');
const cfg=path.join(tmp.path,'in.json');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const cyan=await sharp(detail,{raw:{width:512,height:512,channels:3}}).png().toBuffer();
const asset=sha(cyan);
await fs.writeFile(path.join(tmp.path,'cyan.png'),cyan);
await fs.writeFile(input,bytes);
await fs.writeFile(cfg,JSON.stringify({model:{file:input,sha256:sha(bytes),uvSha256:''},revision:d.revision,out,textureSize:512,renderUdimTiles,
  material:name,bake:{files:{},activeChannels:[]},textureRoot:tmp.path,textureSetBakes:{},
  assetFiles:{assetRoot:tmp.path,assets:{[asset]:{file:'cyan.png'}}},
  textureLayout:{[name]:{tiles:[{number:sparse?1501:1001,color:'#ff0000'},{number:sparse?1510:1002,asset:reveal?undefined:asset,maps}]}}}));
// Exercise the same verified bake delivery path used by renderPaintFrame.
execFileSync(paintToolsExecutable(),[renderUdimTiles?'export-baked-glb':'model-glb',cfg]);
const exported=unpack(await fs.readFile(out)),{doc,bin}=exported;
const slots=doc.materials.flatMap((m,i)=>m.name===name?[i]:[]);
assert.equal(slots.length,split?2:1);
// A delivered atlas and each split render tile have finite borders. glTF's
// default REPEAT would blend the opposite edge into the first/last texel.
for(const slot of slots){
  const material=doc.materials[slot],pbr=material.pbrMetallicRoughness;
  for(const info of [pbr.baseColorTexture,pbr.metallicRoughnessTexture,material.normalTexture,
      material.occlusionTexture,material.emissiveTexture]){
    if(!info||info.index<(file.doc.textures?.length??0))continue;
    const sampler=doc.samplers?.[doc.textures[info.index].sampler];
    assert.deepEqual([sampler?.wrapS??10497,sampler?.wrapT??10497],[33071,33071],'UDIM tile must not wrap');
  }
}
function texture(slot,key){
  const material=doc.materials[slot],info=material.pbrMetallicRoughness[key]??material[key];
  const view=doc.bufferViews[doc.images[doc.textures[info.index].source].bufferView];
  return sharp(bin.subarray(view.byteOffset,view.byteOffset+view.byteLength));
}
const image=texture(slots.at(-1),'baseColorTexture');
const {width,height}=await image.metadata();
console.log('M-01 UDIM',split?'render tile':crossing?'crossing atlas':'atlas',width,height,'pixels');
assert.deepEqual([width,height],[512,split?512:256]);
if(opacityPage||reveal){
  const shared=await texture(slots[0],'baseColorTexture').ensureAlpha().raw().toBuffer();
  const local=await texture(slots.at(-1),'baseColorTexture').ensureAlpha().raw().toBuffer();
  console.log('M-01 source and local coverage',shared[3],local.at(-1));
  assert.equal(shared[3],reveal?(split?0:128):255);
  assert.equal(local.at(-1),187);
  assert.equal(doc.materials[slots.at(-1)].alphaMode,'BLEND');
}
const pixels=await image.removeAlpha().raw().toBuffer();
const redStart=await texture(slots[0],'baseColorTexture').removeAlpha().raw().toBuffer();
assert.deepEqual([...redStart.slice(0,3)],[255,0,0]);
if(split)assert.equal(sha(pixels),sha(detail),'every stripe survives');
else {
  // The two sRGB samples 0 and 48 average to 32 in linear light.
  for(let y=0;y<height;y++)for(let x=width/2;x<width;x++)assert.equal(pixels[(y*width+x)*3],32);
  assert.deepEqual([...pixels.slice(-3)],[32,255,255]);
}
const roughness=await texture(slots.at(-1),'metallicRoughnessTexture').extractChannel(1).raw().toBuffer();
assert.equal(roughness.at(-1),128);
if(secondary){
  for(const slot of slots){
    assert.deepEqual(doc.materials[slot].occlusionTexture,shell.occlusionTexture);
    assert.equal((await texture(slot,'occlusionTexture').raw().toBuffer())[0],118);
  }
}
if(aoPage){
  async function readAo(slot,at){
    const {strength=1}=doc.materials[slot].occlusionTexture;
    const pixels=await texture(slot,'occlusionTexture').extractChannel(0).raw().toBuffer();
    return Math.round(255+(pixels.at(at)-255)*strength);
  }
  const shared=await readAo(slots[0],0),local=await readAo(slots.at(-1),-1);
  console.log('M-01 AO shared / local',shared,local);
  assert.equal(shared,128);
  assert.equal(local,64);
}
if(hdr){
  const linear=x=>x<=10?x/3294.6:((x/255+.055)/1.055)**2.4;
  async function readEmission(slot,last){
    const {emissiveFactor,extensions,emissiveTexture}=doc.materials[slot];
    const strength=extensions?.[emissive]?.emissiveStrength??1;
    const pixels=emissiveTexture?await texture(slot,'emissiveTexture').removeAlpha().raw().toBuffer():Buffer.from([255,255,255]);
    return emissiveFactor.map((value,i)=>value*strength*linear(pixels.at(last?i-3:i)));
  }
  const shared=await readEmission(slots[0],false),local=await readEmission(slots.at(-1),true);
  console.log('M-01 HDR shared / local',shared,local);
  for(const [i,expected] of [4,0,0].entries())assert.ok(Math.abs(shared[i]-expected)<.01);
  for(const [i,code] of [64,255,255].entries())assert.ok(Math.abs(local[i]-linear(code))<.006);
}
if(normalPage){
  async function readNormal(slot,last){
    const {scale=1}=doc.materials[slot].normalTexture;
    const pixels=await texture(slot,'normalTexture').removeAlpha().raw().toBuffer();
    const n=[0,1,2].map(i=>(pixels.at(last?i-3:i)*2-255)*(i===2?1:scale));
    return n[0]/Math.hypot(...n);
  }
  const shared=await readNormal(slots[0],false),local=await readNormal(slots.at(-1),true);
  console.log('M-01 tangent X shared / local',shared,local);
  assert.ok(Math.abs(shared)<.005&&Math.abs(local-171/Math.hypot(171,1,193))<.005);
}
assert.equal(sha(await fs.readFile(input)),sha(bytes),'source GLB was not rewritten');
const source=unpack(bytes);
let verified=0;
for(const [meshId,m] of doc.meshes.entries())for(const [index,p] of m.primitives.entries()){
  if(doc.materials[p.material].name!==name)continue;
  const a=rows(exported,p.attributes.TEXCOORD_0,'VEC2');
  const original=source.doc.meshes[meshId].primitives[index];
  const b=rows(source,original.attributes.TEXCOORD_0,'VEC2');
  if(secondary)assert.deepEqual(rows(exported,p.attributes.TEXCOORD_1,'VEC2'),rows(source,original.attributes.TEXCOORD_1,'VEC2'));
  assert.equal(p.material,slots[verified%slots.length]);
  const skip=(verified%2)*((sparse?8:0)+(split?1:0));
  assert.ok(a.every(([u,v],i)=>Math.abs(u*(split?1:2)+skip-b[i][0])<1e-6&&Math.abs(v-(sparse?50:0)-b[i][1])<1e-6));
  assert.ok(a.every(([u,v])=>u>=0&&v>=0&&u<=1&&v<=1));
  verified++;
}
assert.equal(verified,count);
console.log('PASS M-01 GLB',count,'parts');
const settings={width:384,height:288,samples:3,maxBounces:hdr?1:2,transparent:false,fileFormat:'PNG',bitDepth:8,
  device:'cpu',camera:{projection:'orthographic',eye:[2,1.7,3],target:[0,.36,0],up:[0,1,0],orthoHeight:1.65}};
// Measure emissive texels separately from AgX highlight desaturation and light spill.
const emissionPass=hdr?{appearance:{viewTransform:'Raw',look:'None',exposure:0,gamma:1},
  lighting:{preset:'custom',rotation:0,lightStrength:0,environmentStrength:0,environmentColor:'#000000',lights:[]}}:{};
let frame=0;
async function render(region){
  const input={settings,region,...emissionPass,material:name,maps:{},visibility:{},defaultVisibility:{}};
  const files={'/input/model.glb':out};
  if(!process.argv.includes('--native'))return renderPathTrace(input,files,{onSample(){}});
  const pngFile=path.join(tmp.path,'native-'+(frame++)+'.png');
  const result=await renderNativeFrame({...input,deliveredAtlas:true,settings:{...settings,device:'auto'}},files,{pngFile});
  assert.ok(result.textureSampling.uploads>0);
  console.log('Native tiles',result.textureSampling.backend,result.textureSampling.uploads,result.textureSampling.totalMs);
  return {png:await fs.readFile(pngFile)};
}
const result=await render();
await fs.writeFile(path.join(tmp.path,'render.png'),result.png);
const rgb=await sharp(result.png).removeAlpha().raw().toBuffer();
let red=0,blue=0;
for(let i=0;i<rgb.length;i+=3){
  if(rgb[i]>100&&rgb[i+1]<rgb[i]/2)red++;
  if(rgb[i+1]>100&&rgb[i]<rgb[i+1]/2&&rgb[i+2]>100)blue++;
}
assert.ok(red>100&&blue>100,'red='+red+' cyan='+blue);
console.log('PASS path trace',red,blue,tmp.path);
if(process.argv.includes('--repeat')){
  const next=await render();
  const again=await sharp(next.png).removeAlpha().raw().toBuffer();
  const delta=rgb.reduce((sum,v,i)=>sum+Math.abs(v-again[i]),0)/rgb.length;
  console.log('M-01 repeat RGB',sha(rgb),sha(again),'mean absolute error',delta);
  assert.equal(sha(rgb),sha(again),'same rig and camera should render the same samples');
}
if(process.argv.includes('--crop')){
  const region={frame:[384,288],pixels:[107,67,268,182],output:[161,115],crop:true};
  const detail=await render(region);
  const actual=await sharp(detail.png).ensureAlpha().raw().toBuffer();
  const expected=await sharp(result.png).extract({left:107,top:67,width:161,height:115}).ensureAlpha().raw().toBuffer();
  assert.equal(sha(actual),sha(expected),'detail must retain full-frame rays, sample positions and quantization');
  console.log('PASS M-01 odd-sized crop matches the same pixels of the full image',sha(actual));
  if(process.argv.includes('--keep-frame')){
    const frame=await render({...region,output:region.frame,crop:false});
    const kept=await sharp(frame.png).ensureAlpha().raw().toBuffer();
    const canvas=Buffer.alloc(384*288*4);
    for(let i=3;i<canvas.length;i+=4)canvas[i]=255;
    for(let j=0;j<115;j++)actual.copy(canvas,((67+j)*384+107)*4,j*161*4,(j+1)*161*4);
    assert.equal(sha(kept),sha(canvas),'a preserved frame must place the same pixels on the opaque background');
    console.log('PASS M-01 retained output canvas, unshifted detail with untraced margins',sha(kept));
  }
}
