// UV page previews must match one channel at a time. Reusing the primary
// material is different from reusing an override belonging only to 1001.
import sharp from 'sharp';
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const endpoint=base+'/api/projects/'+project;
  const doc=await (await fetch(endpoint)).json();
  // One page contains a transparent center and known different R/G/B
  // channels. The other page uses M-01's real Porcelain stack.
  const pixels=Buffer.alloc(512*512*4);
  for(let i=0;i<512*512;i++){
    if(Math.abs(i%512-256)<64&&Math.abs((i>>9)-256)<64)continue;
    pixels.set([64,176,231,255],i*4);
  }
  pixels.set([211,60,176,0,200,41,190,1]);
  const png=await sharp(pixels,{raw:{width:512,height:512,channels:4}}).png().toBuffer();
  async function add(revision,name,body){
    const options=encodeURIComponent(JSON.stringify({revision,name}));
    const upload=await fetch(endpoint+'/paint/assets?options='+options,{method:'POST',
      headers:{Origin:base,'Content-Type':'image/png'},body});
    if(!upload.ok)throw Error((await upload.text()).slice(0,220));
    return upload.json();
  }
  const {asset:art,document:updated}=await add(doc.revision,'UV-channel-reference.png',png);
  // Preserve low bytes of R, independently of G/B and even at A=0.
  const wide=new Uint16Array(512*512*4);
  for(let i=0;i<wide.length;i+=4)wide.set([0x7ef5,0x11aa,0xbcc8,0],i);
  wide.set([0x1314,0x3311,0xff22,0,0x13f3,0x813c,0x121b,1]);
  const deep=await sharp(wide,{raw:{width:512,height:512,channels:4}}).toColourspace('rgb16').png().toBuffer();
  const {asset:height,document:next}=await add(updated.revision,'UV-channel-16.png',deep);
  const bars=Buffer.alloc(512*512*4);
  for(let i=0;i<bars.length;i+=8)bars.set([0,17,99,255,255,17,99,0],i);
  const source=await sharp(bars,{raw:{width:512,height:512,channels:4}}).png().toBuffer();
  const {asset:stripe,document}=await add(next.revision,'UV-channel-bars.png',source);
  const stored=await fetch(endpoint+'/paint/assets/'+art.id);
  const raw=await sharp(Buffer.from(await stored.arrayBuffer())).raw().toBuffer();
  assert.deepEqual(raw.subarray(0,8),pixels.subarray(0,8));
  const result=await fetch(endpoint+'/paint/commands',{method:'POST',
    headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:document.revision,operations:[{op:'textureLayout',layout:{
      Porcelain:{size:512,tiles:[{number:1001,asset:art.id,size:512,maps:{metallic:{asset:art.id},height:{asset:height.id}}},{number:1012,size:1024,maps:{height:{asset:height.id},
        alpha:{color:'#60a0ff'},roughness:{color:'#20ff40'}}}]}
    }}]})
  });
  if(!result.ok)throw Error((await result.text()).slice(0,220));
  await a.load(project);await a.key('Home');await a.key('Shift+z');
  const channel=async name=>{
    await a.editor.getByRole('button',{name:'图像通道',exact:true}).click();
    await page.getByRole('option',{name,exact:true}).click();
  };
  const sample=()=>a.editor.evaluate(node=>{
    const source=node.querySelector('canvas[aria-label="UV 画布"]'),overlay=node.querySelector('canvas.uv-lines');
    const box=source.getBoundingClientRect(),frame=overlay.getBoundingClientRect();
    const ratio=overlay.width/frame.width;
    const rgba=(c,x,y)=>Array.from(c.getContext('2d').getImageData(x,y,1,1).data);
    const read=(u,v)=>rgba(overlay,Math.floor((box.x-frame.x+u*box.width)*ratio),Math.floor((box.y-frame.y+v*box.height)*ratio));
    // CSS layout can differ by a subpixel from the physical canvas.
    // Compare averages over the same central half of the map.
    const mean=(c,x,y,w,h)=>{
      const probe=document.createElement('canvas');
      probe.width=probe.height=16;
      const g=probe.getContext('2d');
      g.drawImage(c,x,y,w,h,0,0,16,16);
      const values=g.getImageData(0,0,16,16).data,sum=[0,0,0];
      for(let i=0;i<values.length;i+=4)for(let j=0;j<3;j++)sum[j]+=values[i+j];
      return sum.map(n=>Math.round(n/256));
    };
    const base=mean(source,source.width*.25,source.height*.25,source.width*.5,source.height*.5);
    const second=mean(overlay,(box.x-frame.x+1.25*box.width)*ratio,(box.y-frame.y-.75*box.height)*ratio,
      box.width*.5*ratio,box.height*.5*ratio);
    return {base,second,width:source.width,opacity:Number(source.style.opacity),primary:read(.5,.5),other:read(1.5,-.5)};
  });
  await until(async()=>{const s=await sample();return s.width>1&&s.base[0]>0;},'共用底图');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const color=await sample();
  await channel('不透明度');
  await until(async()=>Math.abs((await sample()).other[0]-96)<=1,'切换不透明度');
  const alpha=await sample();
  await channel('粗糙度');
  await until(async()=>Math.abs((await sample()).other[0]-32)<=1,'切换粗糙度');
  const roughness=await sample();
  console.log('M-01 1001 + 1012',JSON.stringify({color,alpha,roughness}));
  assert.equal(color.opacity,0);
  assert.equal(color.primary[3],0);
  assert.ok(color.other[3]>0);
  assert.ok(color.base.every((v,i)=>Math.abs(color.second[i]-v)<=3));
  for(const [s,value] of [[alpha,96],[roughness,32]]){
    assert.ok(s.opacity>0);
    assert.equal(s.primary[3],0);
    assert.ok(s.other.slice(0,3).every(v=>Math.abs(v-value)<=1));
  }
  console.log('PASS M-01 independent transparent primary, inherited secondary and scalar channels');
  // Same source PNG on two channels. A scalar preview must not inherit the
  // RGB bitmap from the color channel cache (or vice versa).
  const crop=await page.evaluate(async id=>{
    const {uvTexturePages}=await import('/uv-texture-pages.mjs');
    const doc=await (await fetch('/api/projects/'+id)).json();
    const controller=new AbortController();
    try{
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
      const width=canvas.width=512,height=canvas.height=512;
      const view={size:512,left:0,top:0,width,height};
      let ready;
      const pages=uvTexturePages(controller.signal,()=>ready.resolve());
      const read=async channel=>{
        ready=Promise.withResolvers();
        const draw=()=>{
          ctx.clearRect(0,0,width,height);
          pages(ctx,doc,'Porcelain',view,1,channel);
        };
        draw();
        if(!ctx.getImageData(0,0,width,height).data.some(Boolean)){
          let timer;
          try{
            await Promise.race([ready.promise,new Promise((_,reject)=>{
              timer=setTimeout(()=>reject(Error('瓦片加载超时')),10000);
            })]);
          }finally{clearTimeout(timer);}
          draw();
        }
        return ctx.getImageData(0,0,width,height).data;
      };
      const color=await read('color'),metallic=await read('metallic');
      let opaque=0,invalid=0;
      for(let i=0;i<color.length;i+=4){
        if(color[i+3]===255)opaque++;
        // Canvas premultiplies the color preview. A scalar page still needs
        // the literal source R for a transparent or near-transparent sample.
        const red=i===0?211:i===4?200:color[i];
        if(metallic[i+3]!==255||metallic[i]!==red||metallic[i+1]!==red||metallic[i+2]!==red)invalid++;
      }
      return {opaque,invalid};
    }finally{controller.abort();}
  },project);
  const samples=await page.evaluate(async({id,asset})=>{
    const {scalarBitmap,rgbBitmap}=await import('/texture-scalar-bitmap.mjs');
    const blob=await (await fetch('/api/projects/'+id+'/paint/assets/'+asset)).blob();
    const decode=async(options,read=scalarBitmap)=>{
      const image=await read(blob,options),c=document.createElement('canvas');
      try{
        c.width=image.width;c.height=image.height;
        const ctx=c.getContext('2d');
        ctx.drawImage(image,0,0);
        return [image.width,image.height,...ctx.getImageData(0,0,Math.min(image.width,2),1).data];
      }finally{image.close();}
    };
    const full=await decode(),crop=await decode({crop:[0,0,17,65]});
    const thumb=await decode({crop:[0,0,2,2],resizeWidth:1,resizeHeight:1});
    // Exercise the real WebGL fallback without changing the browser settings.
    const frame=Object.getOwnPropertyDescriptor(globalThis,'VideoFrame');
    let fallback,rgbFallback;
    try{
      delete globalThis.VideoFrame;
      fallback=await decode({crop:[0,0,17,65]});
      rgbFallback=await decode({crop:[0,0,17,65]},rgbBitmap);
    }finally{if(frame)Object.defineProperty(globalThis,'VideoFrame',frame);}
    return {full,crop,thumb,fallback,rgbFallback};
  },{id:project,asset:art.id});
  const row=[211,211,211,255,200,200,200,255];
  assert.deepEqual(samples.full,[512,512,...row]);
  assert.deepEqual(samples.crop,[17,65,...row]);
  assert.deepEqual(samples.fallback,samples.crop);
  assert.deepEqual(samples.rgbFallback,[17,65,211,60,176,255,200,41,190,255]);
  assert.deepEqual(samples.thumb,[1,1,135,135,135,255]);
  console.log('M-01 reference PNG as color and metallic',crop);
  assert.ok(crop.opaque>1000);assert.equal(crop.invalid,0);

  const atlas=await page.evaluate(async({id,asset})=>{
    const {loadStaticPages,tilePages}=await import('/texture-pager.mjs');
    const layout={size:512,tiles:[{number:1001,asset,maps:{normal:{asset},emission:{asset}}}]};
    const sheet=await loadStaticPages(id,layout,tilePages(layout),512,AbortSignal.timeout(10000));
    try{
      return {cells:sheet.cells.length,bytes:[...sheet.atlas.image.getContext('2d').getImageData(0,0,2,1).data]};
    }finally{sheet.atlas.dispose();}
  },{id:project,asset:art.id});
  assert.deepEqual(atlas,{cells:1,bytes:[211,60,176,255,200,41,190,255]});
  // Reading a raw UI thumbnail and an RGB-only material thumbnail in
  // either order must not share their pending jobs or cached results.
  async function preview(asset,rgb){
    const response=await fetch(endpoint+'/paint/assets/'+asset+'/preview'+(rgb?'?channels=rgb':''));
    assert.ok(response.ok);
    const image=await sharp(Buffer.from(await response.arrayBuffer())).raw().toBuffer();
    return [...image.subarray(4*(64*128+64),4*(64*128+65))];
  }
  const [data,ui]=await Promise.all([preview(height.id,true),preview(height.id,false)]);
  assert.deepEqual(data,[126,17,188,255]);
  assert.equal(ui[3],0);
  assert.deepEqual(await preview(height.id,false),ui);
  assert.deepEqual(await preview(height.id,true),data);
  // Reuse one PNG as color, emission, normal and scalar input. Color is
  // averaged in linear light, the normal and scalar keep raw data values.
  const levels=await page.evaluate(async({id,record})=>{
    const {loadStaticPages,tilePages}=await import('/texture-pager.mjs');
    const asset=record.id,layout={size:512,tiles:[{number:1001,asset,
      maps:{emission:{asset},normal:{asset},roughness:{asset}}}]};
    const plan=tilePages(layout,{[asset]:record}),samples=[];
    for(const edge of [256,128]){
      const sheet=await loadStaticPages(id,layout,plan,edge,AbortSignal.timeout(10000));
      try{
        const g=sheet.atlas.image.getContext('2d',{willReadFrequently:true});
        samples.push(plan.pages.map(({index})=>g.getImageData(index%plan.cols*edge+12,
          Math.floor(index/plan.cols)*edge+15,1,1).data[0]));
      }finally{sheet.atlas.dispose();}
    }
    return samples;
  },{id:project,record:stripe});
  assert.deepEqual(levels,[[188,188,128,128],[188,188,128,128]]);
  console.log('M-01 reduced albedo / emission / normal / roughness',levels);
  const pageUrl=endpoint+'/paint/assets/'+stripe.id+'/preview?channels=color&edge=';
  for(const edge of [128,256,128]){
    const bytes=Buffer.from(await (await fetch(pageUrl+edge)).arrayBuffer());
    assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[edge,edge]);
  }
  const exported=await page.evaluate(async id=>{
    const {tilePng,bitmapForTile}=await import('/texture-output.mjs');
    const doc=await (await fetch('/api/projects/'+id)).json();
    let brush;
    const png=async(tile,channel)=>{
      const blob=await tilePng(doc,'Porcelain',tile,channel,AbortSignal.timeout(10000));
      if(channel==='metallic'){
        const image=await bitmapForTile(blob,channel),canvas=document.createElement('canvas');
        try{
          const ctx=canvas.getContext('2d');
          ctx.drawImage(image,0,0);
          brush=Array.from(ctx.getImageData(0,0,2,1).data);
        }finally{image.close();}
      }
      return await new Promise(resolve=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(blob);
      });
    };
    return {rgb:await png(1001,'color'),metal:await png(1001,'metallic'),
      height:await png(1001,'height'),scaled:await png(1012,'height'),constant:await png(1012,'roughness'),brush};
  },project);
  const bytes=name=>Buffer.from(exported[name],'base64');
  assert.ok(bytes('rgb').equals(png));
  assert.deepEqual(exported.brush,row);
  const metal=await sharp(bytes('metal')).raw().toBuffer();
  const constant=await sharp(bytes('constant')).ensureAlpha().raw().toBuffer();
  assert.deepEqual(Array.from(metal.subarray(0,6)),[211,211,211,200,200,200]);
  assert.deepEqual(Array.from(constant.subarray(0,4)),[32,32,32,255]);
  for(const [name,side] of [['height',512],['scaled',1024]]){
    const file=bytes(name);
    assert.deepEqual([file.readUInt32BE(16),file.readUInt32BE(20),file[24],file[25]],[side,side,16,0]);
    const raw=await sharp(file).toColourspace('grey16').raw({depth:'ushort'}).toBuffer();
    if(name==='height')assert.deepEqual([raw.readUInt16LE(0),raw.readUInt16LE(2)],[0x1314,0x13f3]);
    assert.equal(raw.readUInt16LE(side*side),0x7ef5);
  }
  console.log('PASS: preserved color, scalar R beneath alpha, grayscale constants and 16-bit raw/resized height');

  const mask16=new Uint16Array(512*512*4);
  mask16.set([0x1817,0xffaa,0xccff,0xb202],12);
  const wideMask=await sharp(mask16,{raw:{width:512,height:512,channels:4}}).toColourspace('rgb16').png().toBuffer();
  const small=new Uint16Array(17*13*4);
  for(let i=0;i<small.length;i+=4)small.set([0x1817,0xffaa,0xccff,0xb202],i);
  const smallMask=await sharp(small,{raw:{width:17,height:13,channels:4}}).toColourspace('rgb16').png().toBuffer();
  const painted=await page.evaluate(async({id,mask16,smallMask})=>{
    const {pageCanvas,appendStroke,updateStroke}=await import('/texture-layers.mjs');
    const {tilePng,bitmapForTile}=await import('/texture-output.mjs');
    const endpoint='/api/projects/'+id;
    const signal=AbortSignal.timeout(30000),slot='Porcelain';
    let channel='metallic';
    let doc=await (await fetch(endpoint)).json();
    const importProjectMaps=async(files,origin,{edits})=>{
      const params=new URLSearchParams({revision:origin.revision,udimSlot:slot,udimChannel:channel});
      const body=new FormData();
      for(const file of files)body.append('image',file);
      const response=await fetch(endpoint+'/paint/material-maps?'+params,{method:'POST',signal,body,
        headers:{'X-UDIM-Edits':JSON.stringify(edits)}});
      if(!response.ok)throw Error((await response.text()).slice(0,200));
      doc=(await response.json()).document;
    };
    const read=async()=>{
      const blob=await tilePng(doc,slot,1001,channel,signal);
      const image=await bitmapForTile(blob,channel,{crop:[0,0,3,1]});
      try{
        const ctx=pageCanvas(3).getContext('2d');
        ctx.drawImage(image,0,0);
        return Array.from(ctx.getImageData(0,0,3,1).data);
      }finally{image.close();}
    };
    const overlay=pageCanvas(512),ink=overlay.getContext('2d');
    ink.fillStyle='#adadad';ink.fillRect(2,0,1,1);
    const batch=[];
    const edit=await appendStroke(doc,slot,channel,1001,overlay,'paint',batch,signal);
    await importProjectMaps(batch,doc,{edits:[edit]});
    const on=await read();
    await updateStroke(doc,slot,channel,1001,0,{visible:false},{importProjectMaps},signal);
    const off=await read();
    channel='height';
    const file=async()=>{
      const blob=await tilePng(doc,slot,1001,channel,signal);
      return new Promise(resolve=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(blob);
      });
    };
    const dab=async x=>{
      const overlay=pageCanvas(512),ink=overlay.getContext('2d'),batch=[];
      ink.fillStyle='#adadad';ink.fillRect(x,0,1,1);
      const edit=await appendStroke(doc,slot,channel,1001,overlay,'paint',batch,signal);
      await importProjectMaps(batch,doc,{edits:[edit]});
    };
    await dab(2);await dab(3);
    const marked=await file();
    await updateStroke(doc,slot,channel,1001,0,{opacity:47},{importProjectMaps},signal);
    const mixed=await file();
    const mask=pageCanvas(512),maskCtx=mask.getContext('2d');
    maskCtx.fillStyle='#808080';maskCtx.fillRect(3,0,1,1);
    await updateStroke(doc,slot,channel,1001,1,{mask:await new Promise(r=>mask.toBlob(r))},{importProjectMaps},signal);
    const masked=await file();
    maskCtx.fillStyle='#010101';maskCtx.fillRect(3,0,1,1);
    await updateStroke(doc,slot,channel,1001,1,{mask:await new Promise(r=>mask.toBlob(r))},{importProjectMaps},signal);
    const faint=await file();
    const fineMask=new Blob([Uint8Array.from(atob(mask16),c=>c.charCodeAt(0))],{type:'image/png'});
    await updateStroke(doc,slot,channel,1001,1,{mask:fineMask},{importProjectMaps},signal);
    const fine=await file();
    await updateStroke(doc,slot,channel,1001,1,{opacity:82},{importProjectMaps},signal);
    const reloaded=await file();
    const resized=new Blob([Uint8Array.from(atob(smallMask),c=>c.charCodeAt(0))],{type:'image/png'});
    await updateStroke(doc,slot,channel,1001,1,{mask:resized},{importProjectMaps},signal);
    const fitted=await file();
    const maskId=doc.paint.textureLayout[slot].tiles.find(t=>t.number===1001).layers.filter(l=>l.channel===channel)[1].mask;
    const maskDepth=new Uint8Array(await (await fetch(endpoint+'/paint/assets/'+maskId)).arrayBuffer())[24];
    await updateStroke(doc,slot,channel,1001,0,{remove:true},{importProjectMaps},signal);
    await updateStroke(doc,slot,channel,1001,0,{visible:false},{importProjectMaps},signal);
    const restored=await file();
    return {on,off,marked,mixed,masked,faint,fine,reloaded,fitted,maskDepth,restored};
  },{id:project,mask16:wideMask.toString('base64'),smallMask:smallMask.toString('base64')});
  assert.deepEqual(painted.on,[...row,173,173,173,255]);
  assert.deepEqual(painted.off,[...row,64,64,64,255]);
  console.log('PASS: UDIM painting and re-compositing preserve the untouched transparent red samples');
  const original=await sharp(bytes('height')).toColourspace('grey16').raw({depth:'ushort'}).toBuffer();
  const blend=t=>Math.round(0x7ef5+(0xadad-0x7ef5)*t);
  const coverage=0x1817*0xb202/65535**2;
  for(const [name,w0,w1] of [['marked',1,1],['mixed',.47,1],['masked',.47,128/255],
      ['faint',.47,1/255],['fine',.47,coverage],['reloaded',.47,coverage*.82],
      ['fitted',.47,Math.round(coverage*65535)/65535*.82],['restored',0,0]]){
    const file=Buffer.from(painted[name],'base64');
    assert.equal(file[24],16);
    const raw=await sharp(file).toColourspace('grey16').raw({depth:'ushort'}).toBuffer();
    const expected=Buffer.from(original);
    expected.writeUInt16LE(blend(w0),4);
    expected.writeUInt16LE(blend(w1),6);
    if(name==='faint')console.log('M-01 mask 1/255',{actual:raw.readUInt16LE(6),expected:expected.readUInt16LE(6)});
    if(name==='fitted')console.log('M-01 fitted mask',{maskDepth:painted.maskDepth,actual:raw.readUInt16LE(6),expected:expected.readUInt16LE(6)});
    assert.equal(raw.compare(expected),0,name+' must retain 16-bit texels outside the two strokes');
  }
  assert.equal(painted.maskDepth,16);
  console.log('PASS: M-01 height painted twice, opacity, mask and hidden original match every 16-bit texel');
});
