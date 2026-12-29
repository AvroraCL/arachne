// The high-detail patch should match the resident sheet and exported PNG
// when the authored source exceeds the selected tile resolution.
import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,page,project})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const raw=Buffer.alloc(2048*512*4,Buffer.from([0,64,255,255,255,64,0,0]));
  for(let i=1;i<raw.length;i+=4)if(i%(2048*4)>=1024*4||i>=2048*256*4)raw[i]=192;
  const body=await sharp(raw,{raw:{width:2048,height:512,channels:4}}).png().toBuffer();
  const options=encodeURIComponent(JSON.stringify({revision:(await read()).revision,name:'Albedo.1012.png'}));
  const upload=await fetch(route+'/paint/assets?options='+options,{method:'POST',headers:{Origin:base,'Content-Type':'image/png'},body});
  assert.ok(upload.ok);
  const {asset,document}=await upload.json();
  const layout={Signal:{size:512,tiles:[{number:1012,size:1024,asset:asset.id}]}};
  const response=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:document.revision,operations:[{op:'textureLayout',layout}]})});
  assert.ok(response.ok,await response.text());
  const doc=await read();
  const exported=await fetch(route+'/paint/texture-export',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,textureSet:'Signal',tile:1012,channel:'color'})});
  assert.ok(exported.ok);
  const data=await sharp(Buffer.from(await exported.arrayBuffer())).removeAlpha().raw().toBuffer();
  const reference=[0,data.length-3].map(i=>[...data.subarray(i,i+3)]);
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const {overview,detail}=await page.evaluate(async project=>{
    const T=await import('three');
    const {materialPager}=await import('/texture-pager.mjs');
    const doc=await (await fetch('/api/projects/'+project)).json();
    const renderer=new T.WebGLRenderer({preserveDrawingBuffer:true});
    renderer.setSize(256,256);
    const host=renderer.domElement;
    host.style.cssText='position:fixed;left:24px;top:100px;z-index:2000';
    document.body.append(host);
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.1,10);
    camera.position.z=2;
    const geo=new T.PlaneGeometry(2,2),uv=geo.attributes.uv;
    for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)+1,uv.getY(i)-1);
    const material=new T.MeshBasicMaterial();
    scene.add(new T.Mesh(geo,material));
    let cursor=.25;
    const pager=materialPager(host,()=>{},()=>({sourceMaterial:'Signal',u:1+cursor,v:cursor-1}));
    const sample=xy=>{
      renderer.render(scene,camera);
      const gl=renderer.getContext(),bytes=new Uint8Array(4);
      gl.readPixels(xy,xy,1,1,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
      return [...bytes.subarray(0,3)];
    };
    try{
      pager.sync(doc,new Map([['Signal',true]]),512);
      pager.bind(material,'Signal',true);
      pager.setExporting(true);await pager.ready(()=>false);pager.setExporting(false);
      const overview=[sample(64),sample(192)],detail=[];
      for(cursor of [.25,.75]){
        const key=host.dataset.texturePage;
        pager.camera('near'+cursor,1200);
        const until=performance.now()+8000;
        while(host.dataset.texturePage===key&&performance.now()<until)await new Promise(requestAnimationFrame);
        if(host.dataset.texturePage===key)throw Error('texture detail did not load');
        detail.push(sample(cursor*256));
      }
      return {overview,detail};
    }finally{pager.dispose();geo.dispose();material.dispose();renderer.dispose();}
  },project);
  if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'udim-detail.png')});
  console.log({reference,overview,detail});
  assert.deepEqual(overview,reference);
  assert.deepEqual(detail,reference);
});
