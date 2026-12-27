import assert from 'node:assert/strict';
import {meshMime} from '../public/mesh-wire.mjs';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {layoutSvg} from '../public/uv-layout-export.mjs';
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
  const options=editor.getByRole('button',{name:'UV 参考选项',exact:true});
  const choose=async(...items)=>{
    await options.click();
    for(const name of items)await page.getByRole('menuitem',{name,exact:true}).click({timeout:5000});
  };
  const verify=async (mesh,edges=mesh.edges)=>{
    const expected=await (await layoutSvg(mesh.points,edges,1001,[1024,512])).text();
    const actual=(await blob()).toString().replace('#a7dbfd','#191919');
    assert.ok(actual===expected,'绘制叠图必须与导出的 SVG 路径逐字节一致');
    const canvas=editor.getByLabel('图像文档画布');
    assert.equal(await overlay.evaluate(e=>e.style.transform),await canvas.evaluate(e=>e.style.transform));
  };
  await choose('当前 UV 线稿');
  await verify(second);
  await choose('纹理集',main);
  await verify(first);
  await choose('原 UV 参考');
  assert.ok((await blob()).equals(original));
  await choose('纹理集','跟随图像绑定');
  assert.ok((await blob()).equals(signal));
  await toggle.click();
  assert.equal((await read()).revision,revision);
  await write('mesh-edit',{operation:{type:'uvCopy',material:other,set:1,from:0}});
  await write('mesh-edit',{operation:{type:'uvAtlas',method:'unwrap',material:other,margin:8,
    angle:48,rotate:true,keepPaint:true,size:[4096,4096]}});
  const after=(await read()).revision;
  const afterLayout=await write('mesh-edit',{preview:true,uvMaterial:other,uvSet:0});
  const updated=uvTopology(afterLayout.layout);
  assert.notDeepEqual(updated.points[0],second.points[0]);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=drawing]:enabled').click();
  const [reply]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/paint/mesh-edit')&&r.request().postDataJSON()?.uvMaterial===other),
    choose('当前 UV 线稿')
  ]);
  assert.equal(reply.headers()['content-type'],meshMime);
  const oldSize=Buffer.byteLength(JSON.stringify(afterLayout)),guideSize=(await reply.body()).byteLength;
  assert.ok(guideSize<oldSize);
  console.log('M-01 drawing guide',oldSize,'→',guideSize);
  await verify(updated);
  const info=editor.locator('.document-uv-guide-notice');
  assert.match(await info.textContent(),/Signal.*当前 UV 1/);
  const ruler=editor.locator('.document-ruler-top:visible');
  if(await ruler.count()){
    const bounds=await ruler.boundingBox();
    assert.ok((await info.boundingBox()).y>=bounds.y+bounds.height);
  }
  const meshReads=[];
  page.on('request',r=>{
    if(r.url().endsWith('/paint/mesh-edit')&&r.postDataJSON()?.preview)meshReads.push(r.postDataJSON().uvSet);
  });
  await choose('当前 UV 轮廓');
  const outlines=updated.edges.filter(e=>e.boundary);
  assert.ok(outlines.length&&outlines.length<updated.edges.length);
  await verify(updated,outlines);
  const url=await overlay.getAttribute('src');
  await choose('参考不透明度','50%');
  assert.equal(await overlay.evaluate(e=>e.style.opacity),'0.5');
  assert.equal(await overlay.getAttribute('src'),url,'调节不透明度不重读网格');
  if(process.env.UV_GUIDE_CAPTURE)await editor.screenshot({path:process.env.UV_GUIDE_CAPTURE});
  await choose('当前 UV 线稿');
  await verify(updated);
  assert.deepEqual(meshReads,[],'switching contours and wire should reuse the encoded edge list');
  await choose('UV 通道','UV 2');
  await verify(second);
  assert.match(await info.textContent(),/Signal.*当前 UV 2/);
  assert.deepEqual(meshReads,[1]);
  await choose('原 UV 参考');
  const registered=await png('?textureSet=Signal');
  assert.ok((await blob()).equals(registered));
  assert.equal(await overlay.evaluate(e=>e.style.opacity),'');
  assert.equal((await read()).revision,after);
  console.log('轮廓和完整线数',outlines.length,updated.edges.length);
  console.log('UV 线稿与导出一致，展开前后岛数',second.groups[3].length,updated.groups[3].length);
});
