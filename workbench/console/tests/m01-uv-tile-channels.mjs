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
  const options=encodeURIComponent(JSON.stringify({revision:doc.revision,name:'UV-channel-reference.png'}));
  const upload=await fetch(endpoint+'/paint/assets?options='+options,{method:'POST',
    headers:{Origin:base,'Content-Type':'image/png'},body:png});
  if(!upload.ok)throw Error((await upload.text()).slice(0,220));
  const {asset:art,document}=await upload.json();
  const stored=await fetch(endpoint+'/paint/assets/'+art.id);
  const raw=await sharp(Buffer.from(await stored.arrayBuffer())).raw().toBuffer();
  assert.deepEqual(raw.subarray(0,8),pixels.subarray(0,8));
  const result=await fetch(endpoint+'/paint/commands',{method:'POST',
    headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:document.revision,operations:[{op:'textureLayout',layout:{
      Porcelain:{size:512,tiles:[{number:1001,asset:art.id,size:512,maps:{metallic:{asset:art.id}}},{number:1012,maps:{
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
    const {scalarBitmap}=await import('/texture-scalar-bitmap.mjs');
    const blob=await (await fetch('/api/projects/'+id+'/paint/assets/'+asset)).blob();
    const decode=async options=>{
      const image=await scalarBitmap(blob,options),c=document.createElement('canvas');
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
    let fallback;
    try{
      delete globalThis.VideoFrame;
      fallback=await decode({crop:[0,0,17,65]});
    }finally{if(frame)Object.defineProperty(globalThis,'VideoFrame',frame);}
    return {full,crop,thumb,fallback};
  },{id:project,asset:art.id});
  const row=[211,211,211,255,200,200,200,255];
  assert.deepEqual(samples.full,[512,512,...row]);
  assert.deepEqual(samples.crop,[17,65,...row]);
  assert.deepEqual(samples.fallback,samples.crop);
  assert.deepEqual(samples.thumb,[1,1,135,135,135,255]);
  console.log('M-01 reference PNG as color and metallic',crop);
  assert.ok(crop.opaque>1000);assert.equal(crop.invalid,0);
});
