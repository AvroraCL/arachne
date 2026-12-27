// Render a crop of M-01's real 4K markings through the UV canvas. A small
// shared material must not downsample a larger, independent texture at 1:1.
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page})=>{
  const doc=await (await fetch(base+'/api/projects/'+project)).json();
  const asset=Object.values(doc.paint.assets).find(a=>a.name.includes('M-01'));
  assert.equal(asset.width,4096);
  const response=await fetch(base+'/api/projects/'+project+'/paint/commands',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,operations:[{op:'textureLayout',layout:{
      Porcelain:{size:512,tiles:[{number:1012,size:4096,asset:asset.id}]}
    }}]})
  });
  assert.ok(response.ok);
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  const result=await page.evaluate(async({id,asset})=>{
    const {uvTexturePages}=await import('/uv-texture-pages.mjs');
    const {readTile}=await import('/texture-layout.mjs');
    const doc=await (await fetch('/api/projects/'+id)).json();
    const controller=new AbortController();
    const bitmap=await createImageBitmap(await readTile(id,asset,controller.signal));
    try{
      const canvas=document.createElement('canvas'),w=canvas.width=1280,h=canvas.height=768;
      const g=canvas.getContext('2d',{willReadFrequently:true});
      // Pick the densest part of the lettering from a low-cost thumbnail.
      g.drawImage(bitmap,0,0,256,256);
      const thumbnail=g.getImageData(0,0,256,256).data;
      let x=0,y=0,best=0;
      for(let j=0;j<=256-h/16;j+=8)for(let i=0;i<=256-w/16;i+=8){
        let count=0;
        for(let row=j;row<j+h/16;row++)for(let col=i;col<i+w/16;col++)count+=thumbnail[(256*row+col)*4];
        if(count>best){x=i*16;y=j*16;best=count;}
      }
      g.clearRect(0,0,w,h);g.drawImage(bitmap,-x,-y);
      const original=g.getImageData(0,0,w,h).data;
      const {promise,resolve}=Promise.withResolvers();
      const pages=uvTexturePages(controller.signal,resolve);
      const draw=()=>{
        g.clearRect(0,0,w,h);
        pages(g,doc,'Porcelain',{width:w,height:h,size:4096,left:-4096-x,top:4096-y},1,'color');
      };
      draw();
      let timeout;
      try{
        await Promise.race([promise,new Promise((_,reject)=>{
          timeout=setTimeout(()=>reject(Error('UV tiles timed out')),10000);
        })]);
      }finally{clearTimeout(timeout);}
      draw();
      const actual=g.getImageData(0,0,w,h).data;
      let different=0,ink=0;
      for(let i=w*28*4;i<actual.length;i+=4){
        if(original[i])ink++;
        if(original[i]!==actual[i]||original[i+1]!==actual[i+1]||original[i+2]!==actual[i+2]||original[i+3]!==actual[i+3])different++;
      }
      return {x,y,ink,different};
    }finally{bitmap.close();controller.abort();}
  },{id:project,asset:asset.id});
  console.log('M-01 4K decal at 1:1 over a 512 base',result);
  assert.ok(result.ink>1000);
  assert.equal(result.different,0);
});
