// Place precise low bytes on M-01's Porcelain height channel. The viewport
// sends 11-byte donor samples (destination y/x, tile, U/V, coverage).
import sharp from 'sharp';
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page})=>{
  const url=base+'/api/projects/'+project;
  const doc=async()=> (await fetch(url)).json();
  const slot=(await doc()).source.material,channel='height';
  const mode='clone',side=512;
  const start=0x7ef5,donor=0x135c,second=0x88ee;
  async function input(size,value,name){
    const pixels=new Uint16Array(size*size*4);
    for(let i=0;i<pixels.length;i+=4)pixels.set([value,0xbeef,0,0],i);
    if(size===side)pixels[4]=second;
    const body=await sharp(pixels,{raw:{width:size,height:size,channels:4}}).toColourspace('rgb16').png().toBuffer();
    const params=encodeURIComponent(JSON.stringify({revision:(await doc()).revision,name}));
    const r=await fetch(url+'/paint/assets?options='+params,{method:'POST',headers:{Origin:base,'Content-Type':'image/png'},body});
    if(!r.ok)throw Error((await r.text()).slice(0,180));
    return (await r.json()).asset.id;
  }
  const a=await input(side,start,'base.png'),b=await input(1024,donor,'donor.png');
  const layout={size:side,tiles:[{number:1001,maps:{height:{asset:a}}},{number:1012,size:1024,maps:{height:{asset:b}}}]};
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
    return {painted,partial,hidden,smeared};
  },{project,slot,channel,mode});
  for(const [name,scale] of [['painted',1],['partial',.37],['hidden',0],['smeared',.58]]){
    const png=Buffer.from(images[name],'base64');
    assert.equal(png[24],16);
    const actual=await sharp(png).toColourspace('grey16').raw({depth:'ushort'}).toBuffer();
    const expected=Buffer.alloc(side*side*2);
    for(let i=0;i<side*side;i++)expected.writeUInt16LE(i===1?second:start,i*2);
    for(const [i,src,alpha] of [[2,donor,255],[3,second,255],[4,donor,127],[5,donor,255]]){
      const opacity=name==='smeared'?Math.round(257*alpha*scale)/65535:scale*alpha/255;
      expected.writeUInt16LE(Math.round(start+(src-start)*opacity),i*2);
    }
    console.log(name,'donor',actual.readUInt16LE(4),'expected',expected.readUInt16LE(4));
    assert.equal(actual.compare(expected),0,name);
  }
});
