// Place precise low bytes on M-01's Porcelain height and normal channels. The viewport
// sends 11-byte donor samples (destination y/x, tile, U/V, coverage).
import sharp from 'sharp';
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

for(const channel of ['height','normal'])await withUVBrowser(async({base,project,page})=>{
  const url=base+'/api/projects/'+project;
  const doc=async()=> (await fetch(url)).json();
  const slot=(await doc()).source.material,rgb=channel==='normal',components=rgb?3:1;
  const samples=v=>[v,65535-v,v^0x4444].slice(0,components);
  const mode='clone',side=512;
  const start=0x7ef5,donor=0x135c,second=0x88ee;
  async function input(size,value,name){
    const pixels=new Uint16Array(size*size*4);
    for(let i=0;i<pixels.length;i+=4)pixels.set(samples(value),i);
    if(size===side)pixels.set(samples(second),4);
    const body=await sharp(pixels,{raw:{width:size,height:size,channels:4}}).toColourspace('rgb16')
      .png({progressive:rgb&&size!==side}).toBuffer();
    const params=encodeURIComponent(JSON.stringify({revision:(await doc()).revision,name}));
    const r=await fetch(url+'/paint/assets?options='+params,{method:'POST',headers:{Origin:base,'Content-Type':'image/png'},body});
    if(!r.ok)throw Error((await r.text()).slice(0,180));
    return (await r.json()).asset.id;
  }
  const a=await input(side,start,'base.png'),b=await input(1024,donor,'donor.png');
  const layout={size:side,tiles:[{number:1001,maps:{[channel]:{asset:a}}},{number:1012,size:1024,maps:{[channel]:{asset:b}}}]};
  const r=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await doc()).revision,operations:[{op:'textureLayout',layout:{[slot]:layout}}]})});
  if(!r.ok)throw Error((await r.text()).slice(0,240));
  await page.goto(base+'/api/health');
  const images=await page.evaluate(async({project,slot,channel,mode})=>{
    const {appendStroke,strokeSources,updateStroke}=await import('/texture-layers.mjs');
    const {repairOverlay}=await import('/texture-repair.mjs');
    const {tilePng}=await import('/texture-output.mjs');
    const endpoint='/api/projects/'+project,signal=AbortSignal.timeout(30000);
    let doc=await (await fetch(endpoint)).json();
    const bridge={async importProjectMaps(files,origin,{edits}){
      const params=new URLSearchParams({revision:origin.revision,udimSlot:slot,udimChannel:channel});
      const body=new FormData();
      for(const file of files)body.append('image',file);
      const result=await fetch(endpoint+'/paint/material-maps?'+params,{method:'POST',signal,body,
        headers:{'X-UDIM-Edits':JSON.stringify(edits)}});
      if(!result.ok)throw Error((await result.text()).slice(0,220));
      doc=(await result.json()).document;
    }};
    const runs=new DataView(new ArrayBuffer(44));
    function sample(i,x,n,u,v,alpha){
      const at=i*11;
      [0,x,n,u,v].forEach((a,j)=>runs.setUint16(at+2*j,a,true));
      runs.setUint8(at+10,alpha);
    }
    sample(0,2,1012,300,1000,255);
    sample(1,3,1001,128,0,255);
    sample(2,4,1012,65535,65535,127);
    sample(3,5,1012,0,0,255);
    const tile={number:1001,runs};
    const save=async kind=>{
      const files=[],sources=strokeSources(doc,slot,channel,files,signal);
      const overlay=repairOverlay(doc,slot,channel,tile,kind,signal,sources);
      const edit=await appendStroke(doc,slot,channel,1001,overlay,kind,files,signal,sources);
      await bridge.importProjectMaps(files,doc,{edits:[edit]});
    };
    async function pixels(){
      const file=await tilePng(doc,slot,1001,channel,signal);
      return await new Promise(resolve=>{
        const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.readAsDataURL(file);
      });
    }
    await save(mode);
    const painted=await pixels();
    await updateStroke(doc,slot,channel,1001,0,{opacity:37},bridge,signal);
    const partial=await pixels();
    await updateStroke(doc,slot,channel,1001,0,{visible:false},bridge,signal);
    const hidden=await pixels();
    await save('smear');
    const smeared=await pixels();
    // Cover a whole tile with a constant donor. Changing the destination
    // size must not quantize the editable overlay on its next recomposite.
    const all=new DataView(new ArrayBuffer(512*512*11));
    for(let i=0;i<512*512;i++){
      all.setUint16(i*11,i>>9,true);all.setUint16(i*11+2,i&511,true);
      all.setUint16(i*11+4,1012,true);all.setUint8(i*11+10,255);
    }
    tile.runs=all;
    await save(mode);
    const layout=structuredClone(doc.paint.textureLayout);
    layout[slot].tiles.find(t=>t.number===1001).size=1024;
    const changed=await fetch(endpoint+'/paint/commands',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,operations:[{op:'textureLayout',layout}]})});
    if(!changed.ok)throw Error((await changed.text()).slice(0,240));
    doc=await (await fetch(endpoint)).json();
    await updateStroke(doc,slot,channel,1001,2,{opacity:100},bridge,signal);
    const resized=await pixels();
    // A cropped 8-bit dab touches the last two samples of a 16-bit page.
    // Replaying the stored layer must exactly match the worker's fresh edit.
    const {strokeSurfaces}=await import('/texture-layers.mjs');
    const patch=strokeSurfaces()(1024,1022,1023,2,1),files=[];
    const ctx=patch.surface.getContext('2d');
    ctx.fillStyle='#aaaaaa';ctx.fillRect(0,0,1,1);
    ctx.fillStyle='rgba(255,255,255,0.498)';ctx.fillRect(1,0,1,1);
    const edit=await appendStroke(doc,slot,channel,1001,patch,'paint',files,signal);
    await bridge.importProjectMaps(files,doc,{edits:[edit]});
    const fresh=await pixels();
    await updateStroke(doc,slot,channel,1001,3,{opacity:100},bridge,signal);
    return {painted,partial,hidden,smeared,resized,fresh,replayed:await pixels(),origin:edit.origin};
  },{project,slot,channel,mode});
  const decode=async name=>{
    const png=Buffer.from(images[name],'base64');
    assert.equal(png[24],16);
    return sharp(png).removeAlpha().toColourspace(rgb?'rgb16':'grey16').raw({depth:'ushort'}).toBuffer();
  };
  const fill=(buffer,i,values)=>values.forEach((v,c)=>buffer.writeUInt16LE(v,2*(i*components+c)));
  for(const [name,scale] of [['painted',1],['partial',.37],['hidden',0],['smeared',.58]]){
    const actual=await decode(name);
    const expected=Buffer.alloc(side*side*components*2);
    const base=samples(start);
    for(let i=0;i<side*side;i++)fill(expected,i,i===1?samples(second):base);
    for(const [i,src,alpha] of [[2,donor,255],[3,second,255],[4,donor,127],[5,donor,255]]){
      const opacity=name==='smeared'?Math.round(257*alpha*scale)/65535:scale*alpha/255;
      fill(expected,i,samples(src).map((v,c)=>Math.round(base[c]+(v-base[c])*opacity)));
    }
    console.log(channel,name,'donor',actual.readUInt16LE(4*components),'expected',expected.readUInt16LE(4*components));
    assert.equal(actual.compare(expected),0,name);
  }
  const resized=await decode('resized'),colors=samples(donor);
  assert.equal(resized.length,1024*1024*components*2);
  console.log(channel,'resized',resized.readUInt16LE(0),'expected',donor);
  assert.ok(new Uint16Array(resized.buffer,resized.byteOffset,resized.length/2).every((v,i)=>v===colors[i%components]));
  assert.deepEqual(images.origin,[1022,1023]);
  fill(resized,1024**2-2,colors.map(()=>0xaaaa));
  fill(resized,1024**2-1,colors.map(v=>Math.round(v+(65535-v)*127/255)));
  for(const mode of ['fresh','replayed'])assert.equal((await decode(mode)).compare(resized),0,mode);
  console.log('PASS M-01 cropped',channel,'stroke and full layer replay agree at all 1,048,576 pixels');
});
