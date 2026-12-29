import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {unpack,writer} from '../mesh-glb.mjs';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,page,project})=>{
  const origin={Origin:base};
  const view=await (await fetch(base+'/api/projects/'+project+'/viewport',{headers:origin})).json();
  const model=await fetch(new URL(view.modelUrl,base));
  assert.ok(model.ok);
  const {doc,bin}=unpack(Buffer.from(await model.arrayBuffer())),glb=writer(doc,bin);
  const index=doc.materials.findIndex(m=>m.name==='Porcelain');
  assert.ok(index>=0);
  doc.materials[index].alphaMode='BLEND';
  for(const mesh of doc.meshes)for(const part of mesh.primitives)if(part.material===index){
    const count=doc.accessors[part.attributes.POSITION].count;
    part.attributes.COLOR_0=glb.attribute(Array.from({length:count},()=>[1,0,0,.5]).flat(),'VEC4',5126);
  }
  const response=await fetch(base+'/api/projects/model-import?material='+index,{method:'POST',headers:{...origin,'Content-Type':'model/gltf-binary'},body:glb.finish()});
  if(!response.ok)throw Error(await response.text());
  const imported=await response.json(),route=base+'/api/projects/'+imported.id;
  const edit={op:'add',kind:'fill',patch:{name:'Vertex test',channels:{color:true,metallic:true,roughness:true,alpha:true},
    values:{color:'#dca030',metallic:.2,roughness:.6,alpha:.8}}};
  const prepared=await fetch(route+'/paint/commands',{method:'POST',headers:{...origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:imported.revision,operations:[edit]})});
  if(!prepared.ok)throw Error(await prepared.text());
  const expected={color:[220,0,0],metallic:[51,51,51],roughness:[153,153,153],alpha:[102,102,102]};
  async function inspect(label){
    await page.goto(base+'/paint.html?project='+imported.id,{waitUntil:'domcontentloaded'});
    await page.locator('[data-area-mode=material]:enabled').click();
    const viewport=page.locator('.editor-viewport[data-state=ready][data-material-inspection]:visible').first();
    await viewport.waitFor();
    const channels=await page.locator('select[aria-label="视口材质通道"]').first().evaluate(s=>Array.from(s.options,o=>o.value));
    const canvas=viewport.locator('canvas').first(),counts={};
    for(const channel of channels.filter(Boolean)){
      await canvas.press('c');
      await viewport.and(page.locator('[data-inspected-channel="'+channel+'"]')).waitFor({timeout:5000});
      if(!expected[channel])continue;
      const screenshot=await viewport.screenshot();
      if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'m01-vertex-'+label+'-'+channel+'.png')});
      const data=await sharp(screenshot).removeAlpha().raw().toBuffer();
      const [r,g,b]=expected[channel];
      let n=0,red=0;
      for(let i=0;i<data.length;i+=3){
        if(data[i]===r&&data[i+1]===g&&data[i+2]===b)n++;
        if(data[i]&&data[i+1]===0&&data[i+2]===0)red++;
      }
      counts[channel]={n,red};
    }
    console.log(counts);
    return counts;
  }
  const stack=await inspect('stack');
  const layout={Porcelain:{size:512,tiles:[{number:1001,color:'#dca030',maps:{alpha:{color:'#cccccc'}}}]}};
  const update=await fetch(route+'/paint/commands',{method:'POST',headers:{...origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await prepared.json()).revision,operations:[{op:'textureLayout',layout}]})});
  if(!update.ok)throw Error(await update.text());
  const tiled=await inspect('tile');
  for(const counts of [stack,tiled])for(const key of Object.keys(expected)){
    assert.ok(counts[key].n>5000,key);
    if(key!=='color')assert.ok(counts[key].red<100,key+' tinted by vertex RGB');
  }
});
