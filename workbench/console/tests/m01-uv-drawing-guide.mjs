import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {uvTopology} from '../public/uv-topology.mjs';

await withUVBrowser(async ({base,project,page,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=>(await fetch(route)).json();
  const write=async (op,body)=>{
    const r=await fetch(route+'/paint/'+op,{method:'POST',
      headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...body})});
    if(!r.ok)throw Error((await r.text()).slice(0,400));
    return r.json();
  };
  const mesh=async uvMaterial=>uvTopology((await write('mesh-edit',{preview:true,uvMaterial,uvSet:0})).layout);
  const png=async query=>{
    const response=await fetch(route+'/paint/uv-layout'+query);
    if(!response.ok)throw Error((await response.text()).slice(0,400));
    return Buffer.from(await response.arrayBuffer());
  };
  const image=(action,fields)=>({op:'image',action,documentId:'design',...fields});
  await write('commands',{operations:[
    image('create',{patch:{name:'编号',width:1024,height:512}}),
    image('addLayer',{layerId:'paper',kind:'pixel',patch:{name:'底纸'}}),
    {op:'textureSet',name:'Signal',edit:image('bind',{newLayerId:'ink',channel:'color'})}
  ]});
  const main=(await read()).source.material,other='Signal';
  const revision=(await read()).revision;
  const first=await mesh(main),second=await mesh(other);
  const original=await png(''),signal=await png('?textureSet=Signal');
  console.log({main,edges:[first.edges.length,second.edges.length],bytes:[original.length,signal.length],same:original.equals(signal)});
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=drawing]:enabled').click({timeout:45000});
  const toggle=editor.getByRole('button',{name:'原 UV 参考',exact:true});
  const overlay=editor.locator('img.document-uv-guide');
  const blob=async()=>{
    await overlay.waitFor({timeout:10000});
    return Buffer.from(await overlay.evaluate(async img=>{
      await img.decode();return Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer()));
    }));
  };
  await toggle.click();
  const displayed=await blob();
  assert.equal((await fetch(route+'/paint/uv-layout?textureSet=unknown')).ok,false);
  assert.notEqual(first.edges.length,second.edges.length);
  assert.ok(!original.equals(signal),'不同材质的 UV 参考应独立');
  assert.ok(displayed.equals(signal),'图像绑定的材质应优先于工程主材质');
  await toggle.click();await overlay.waitFor({state:'hidden'});
  assert.equal((await read()).revision,revision);
});
