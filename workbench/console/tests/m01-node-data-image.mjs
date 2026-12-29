// The RGB outputs of an unassociated, non-color texture can be active even
// when every input alpha sample is zero. The node preview should show them.
import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {defaultMaterialGraph,makeNode} from '../public/material-graph.mjs';

await withUVBrowser(async({base,page,project,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const raw=Buffer.alloc(512*512*4,Buffer.from([185,50,235,0]));
  const body=await sharp(raw,{raw:{width:512,height:512,channels:4}}).png().toBuffer();
  const options=encodeURIComponent(JSON.stringify({revision:(await read()).revision,name:'Packed.png'}));
  const upload=await fetch(route+'/paint/assets?options='+options,{method:'POST',headers:{Origin:base,'Content-Type':'image/png'},body});
  assert.ok(upload.ok);
  const {asset,document}=await upload.json();
  const graph=defaultMaterialGraph();
  const image=makeNode('image',-240,540,'packed');
  image.params={asset:asset.id,colorSpace:'linear'};
  graph.nodes.push(image,makeNode('separateColor',60,540,'separate'));
  graph.links=graph.links.filter(l=>!['metallic','roughness','ao','alpha'].includes(l.to.port));
  const connect=(node,port,id,key)=>graph.links.push({from:{node,port},to:{node:id,port:key}});
  connect('packed','color','separate','color');
  connect('packed','alpha','pbr','alpha');
  connect('separate','red','pbr','metallic');
  connect('separate','green','pbr','roughness');
  connect('separate','blue','pbr','ao');
  const post=(op,body)=>fetch(route+'/paint/'+op,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await post('commands',{revision:document.revision,operations:[{op:'shader',graph}]});
  assert.ok(result.ok,await result.text());
  const live=async()=>{
    const response=await post('live',{revision:(await read()).revision,format:'pbr8',resolution:512});
    assert.ok(response.ok);
    const data=Buffer.from(await response.arrayBuffer());
    assert.equal(data.length,512*512*15);
    return [3,4,14,13].map(k=>data[k+(256*512+256)*15]);
  };
  const frame=await live();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=modeling]:enabled').click();
  const editor=page.locator('.editor-area[data-editor=shader]').first(),stage=editor.locator('.shader-stage');
  await stage.focus();await page.keyboard.press('Control+Space');await page.keyboard.press('Home');
  const node=stage.locator('[data-node=packed]'),thumb=node.locator('.shader-image-preview img');
  const sample=async name=>{
    await thumb.evaluate(el=>el.decode());
    if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'node-'+name+'.png')});
    const {info,data}=await sharp(await thumb.screenshot()).removeAlpha().raw().toBuffer({resolveWithObject:true});
    const i=((info.height>>1)*info.width+(info.width>>1))*3;
    return [...data.subarray(i,i+3)];
  };
  const preview=await sample('linear');
  console.log({frame,preview});
  assert.deepEqual(frame,[185,50,235,0]);
  assert.deepEqual(preview,frame.slice(0,3));
  const packed=await page.evaluate(async project=>{
    const {encodeTexture}=await import('/texture-output.mjs');
    const doc=await (await fetch('/api/projects/'+project)).json();
    const blob=await encodeTexture(doc,doc.source.material,512,3|4<<8|14<<16|13<<24,[],1,AbortSignal.timeout(30000));
    return await new Promise(resolve=>{
      const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(blob);
    });
  },project);
  const data=await sharp(Buffer.from(packed,'base64')).raw().toBuffer();
  assert.deepEqual([...data.subarray(0,4)],frame);
  const space=node.locator('select[data-param=colorSpace]');
  await space.selectOption('srgb',{force:true});
  const encoding=async space=>until(async()=>{
    const d=await read();
    return d.paint.materialGraph.nodes.find(n=>n.id==='packed').params.colorSpace===space&&d;
  },'颜色空间');
  await encoding('srgb');
  await until(async()=>await space.inputValue()==='srgb','刷新节点');
  const color=await sample('srgb');
  assert.notDeepEqual(color,preview);
  assert.deepEqual(await live(),[124,8,212,0]);
  await stage.focus();await page.keyboard.press('Control+z');
  await encoding('linear');
  await until(async()=>await space.inputValue()==='linear','撤销节点修改');
  assert.deepEqual(await sample('restored'),preview);
  assert.deepEqual(await live(),frame);
});
