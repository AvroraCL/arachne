import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {unpackStrokeBlock} from '../stroke-compaction.mjs';

export async function verifyPanelAnchors({page,api,url,paint,origin,folder:dataFolder,python}){
  const current=await api(url);
  const ready=await api(paint+'/commands',{revision:current.revision,operations:[
    {op:'add',kind:'paint',patch:{name:'下层划痕'}},
    {op:'add',kind:'fill',patch:{name:'显色面漆',maskEnabled:true,channels:{color:true,metallic:false,roughness:false},
      values:{color:'#00ff00',metallic:0,roughness:.5}}}
  ]});
  const [source,target]=ready.paint.layers.slice(-2);
  const layer=page.locator('.editor-area[data-editor=layers]');
  async function saved(action){
    const saved=page.waitForResponse(r=>r.url().endsWith('/paint/commands'));
    await action();const r=await saved;assert.ok(r.ok(),await r.text());return r.json();
  }
  async function frame(doc,mask=true,layerId=target.id){
    const response=await fetch(origin+paint+'/live',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,resolution:256,format:'pbr8',...(mask?{inspectMask:layerId}:{})})});
    assert.equal(response.status,200);return Buffer.from(await response.arrayBuffer());
  }
  const coverage=bytes=>bytes.reduce((n,v,i)=>n+(i%15===0&&v>0),0);
  await page.reload();
  const view=page.locator('.editor-viewport[data-state=ready]').first();
  await view.waitFor();
  await layer.getByRole('button',{name:'选择图层内容 · '+source.name,exact:true}).click();
  const publish=page.getByRole('checkbox',{name:'发布涂装锚点'});
  if(!await publish.isVisible())await page.locator('summary:visible').filter({hasText:'图层设置'}).first().click();
  const published=await saved(()=>publish.check());
  // The HTTP reply can precede the UI commit. Mask selection ignores clicks while busy.
  await page.locator('.editor-viewport[data-rendered-paint-revision="'+published.revision+'"][data-rendered-paint-draft=false]').first().waitFor();
  await page.getByRole('button',{name:'绘制蒙版 · '+target.name,exact:true}).click();
  await page.getByRole('button',{name:'添加效果',exact:true}).click();
  const linked=await saved(()=>page.getByRole('option',{name:'引用锚点',exact:true}).click());
  assert.equal(linked.paint.layers.at(-1).maskEffects[0].source,source.id);
  assert.equal(coverage(await frame(linked)),0);
  await layer.getByRole('button',{name:'选择图层内容 · '+source.name,exact:true}).click();
  const editor=page.locator('.editor-area[data-editor=viewport]').first();
  const mode=editor.getByRole('button',{name:'交互模式',exact:true});
  await mode.click();await page.getByRole('option',{name:'材质绘制',exact:true}).click();
  await editor.getByLabel('前景色',{exact:true}).fill('#ff0000');
  const box=await view.boundingBox(),totals=[],frames=[];
  let doc=linked;
  for(const [offset,n] of [[-.09,1],[0,2],[.09,3]]){
    const commit=page.waitForResponse(r=>r.url().endsWith('/paint/commands')&&r.request().postDataJSON().operations?.[0]?.op==='stroke',{timeout:12000});
    const y=box.y+box.height*(.5+offset);
    await page.mouse.move(box.x+box.width*.46,y);await page.mouse.down();
    await page.mouse.move(box.x+box.width*.52,y,{steps:7});await page.mouse.up();
    const response=await commit;assert.ok(response.ok(),await response.text());doc=await response.json();
    assert.equal(doc.paint.layers.find(l=>l.id===source.id).strokes.length,n);
    await page.waitForFunction(rev=>document.querySelector('.editor-viewport[data-rendered-paint-revision="'+rev+'"][data-rendered-paint-draft=false]'),String(doc.revision));
    frames.push(await frame(doc));totals.push(coverage(frames.at(-1)));
    assert.ok(totals.at(-1)>(totals.at(-2)??0),JSON.stringify(totals));
  }
  const undo=await api(paint+'/undo',{revision:doc.revision});assert.deepEqual(await frame(undo),frames[1]);
  const redo=await api(paint+'/redo',{revision:undo.revision});assert.deepEqual(await frame(redo),frames[2]);
  const material=await frame(redo,false);
  const green=Array.from({length:256*256},(_,i)=>i).find(i=>frames[2][i*15]===255&&material[i*15]===0&&material[i*15+1]===255);
  assert.notEqual(green,undefined,'上层绿色应显示在红色笔触上');
  const savedEffect=redo.paint.layers.at(-1).maskEffects[0];
  const tone=await api(paint+'/commands',{revision:redo.revision,operations:[{op:'update',id:target.id,
    patch:{maskEffects:[{...savedEffect,channel:'luminance'}]}}]});
  assert.equal((await frame(tone))[green*15],54);
  const restored=await api(paint+'/undo',{revision:tone.revision});
  await page.goto(origin);await page.goto(origin+'/paint.html?project='+doc.id);await view.waitFor();
  const reopened=await api(url);
  assert.equal(reopened.paint.layers.at(-1).maskEffects[0].source,source.id);
  assert.deepEqual(await frame(reopened),frames[2]);assert.deepEqual(await frame(reopened,false),material);
  await assert.rejects(api(paint+'/commands',{revision:restored.revision,operations:[{op:'remove',id:source.id}]}),/下层锚点/);
  await assert.rejects(api(paint+'/commands',{revision:restored.revision,operations:[{op:'move',id:source.id,index:restored.paint.layers.length-1}]}),/下层锚点/);
  await assert.rejects(api(paint+'/commands',{revision:restored.revision,operations:[
    {op:'arrange',ids:[source.id],parentId:null,anchorId:target.id,placement:'above'}
  ]}),/下层锚点/);
  async function bake(current,requestId){
    const job=await api(paint+'/preview',{revision:current.revision,requestId});
    let result;
    for(let n=0;n<900;n++){
      result=await api(url+'/jobs/'+job.id);if(result.status==='failed')throw Error(result.error);
      if(result.status==='completed')break;await delay(200);
    }
    assert.equal(result.status,'completed');assert.equal(result.paintReport.uv_unchanged,true);
    const work=path.join(dataFolder,'store','projects',current.id,'jobs',result.id);
    const input=JSON.parse(await fs.readFile(path.join(work,'paint-input.json'),'utf8'));
    const out=path.join(work,'python-reference'), config=path.join(work,'python-reference.json');
    await fs.writeFile(config,JSON.stringify({...input,out}));
    execFileSync(python,['-m','tests.python_reference.paint_worker',config],
      {cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,timeout:90000});
    assert.deepEqual(result.paintReport,JSON.parse(await fs.readFile(path.join(out,'report.json'),'utf8')));
    assert.deepEqual(await fs.readFile(path.join(out,'coverage.png')),
      await fs.readFile(path.join(work,'paint','coverage.png')));
    return result;
  }
  const result=await bake(restored,'anchor-bake');
  const folder=await api(paint+'/commands',{revision:restored.revision,operations:[
    {op:'add',kind:'group',patch:{name:'引用笔迹的文件夹',maskEffects:[savedEffect]}}
  ]});
  assert.deepEqual(await frame(folder,true,folder.paint.layers.at(-1).id),frames[2]);
  const faded=await api(paint+'/commands',{revision:folder.revision,operations:[
    {op:'update',id:source.id,patch:{name:'改名后的划痕',opacity:.5}}
  ]});
  assert.equal((await frame(faded))[green*15],128);
  const hidden=await api(paint+'/commands',{revision:faded.revision,operations:[{op:'update',id:source.id,patch:{visible:false}}]});
  assert.equal(coverage(await frame(hidden)),0);
  const grouped=await api(paint+'/commands',{revision:hidden.revision,operations:[
    {op:'group',ids:[source.id,target.id,folder.paint.layers.at(-1).id],patch:{name:'锚点与蒙版'}}
  ]});
  const destination=grouped.paint.layers.find(l=>l.name==='锚点与蒙版');
  const duplicated=await api(paint+'/commands',{revision:grouped.revision,operations:[{op:'duplicate',id:destination.id}]});
  const copy=duplicated.paint.layers.find(l=>l.name==='锚点与蒙版 · 副本');
  const copySource=duplicated.paint.layers.find(l=>l.parentId===copy.id&&l.anchorPoint);
  const copyTarget=duplicated.paint.layers.find(l=>l.parentId===copy.id&&l.name===target.name);
  assert.notEqual(copySource.id,source.id);
  assert.equal(copyTarget.maskEffects[0].source,copySource.id);
  assert.equal((await api(url)).paint.layers.find(l=>l.id===copyTarget.id).maskEffects[0].source,copySource.id);
  const undoCopy=await api(paint+'/undo',{revision:duplicated.revision});
  assert.deepEqual(undoCopy.paint.layers,grouped.paint.layers);
  const undoGroup=await api(paint+'/undo',{revision:undoCopy.revision});
  assert.deepEqual(undoGroup.paint.layers,hidden.paint.layers);
  const channels={color:true,metallic:true,roughness:true,normal:true,height:true,emission:true,alpha:true,ao:true};
  const values={color:'#589ce3',metallic:.731,roughness:.244,normal:'#aea3f4',height:.67,emission:'#743c27',alpha:.63,ao:.35};
  const edited=await api(paint+'/commands',{revision:undoGroup.revision,operations:[
    {op:'update',id:source.id,patch:{visible:true,channels,opacity:.77,
      channelOpacity:{color:.87,roughness:.61},channelBlend:{normal:'normalCombine',roughness:'overlay'}}},
    {op:'stroke',id:source.id,target:'material',stroke:{uv:true,rect:[.29,.19,.64,.75],opacity:.65,
      feather:11,channels,values,erase:false}},
    {op:'stroke',id:source.id,target:'material',stroke:{uv:true,radius:.029,hardness:.48,opacity:.84,
      stamps:[[.37,.32,.4],[.52,.48,1],[.57,.41,.67]],channels,values,erase:true}},
    {op:'clearUV',id:source.id,rect:[.31,.24,.49,.47],
      polygon:[[.31,.24],[.49,.26],[.46,.47]],feather:8},
    {op:'update',id:target.id,patch:{maskEffects:[{...savedEffect,channel:'luminance'}]}},
    {op:'add',kind:'fill',parentId:folder.paint.layers.at(-1).id,patch:{name:'文件夹锚点接收层',values}}
  ]});
  const editedBake=await bake(edited,'painted-luminance-and-folder-coverage');
  assert.notDeepEqual(editedBake.paintReport.files,result.paintReport.files);
  console.log('Paint, erasure, feathered clear, eight channels, luminance and folder coverage match the 4K reference.');
  const editedFrame=await frame(edited);
  const moved=await api(paint+'/commands',{revision:edited.revision,operations:[
    {op:'transformUV',id:source.id,transform:{
      rect:[.29,.2,.61,.73],offset:[.053,-.081],scale:[.78,1.16],angle:17.5,pivot:[.44,.41],
      interpolation:'linear',feather:13,regions:[[
        [[.29,.2],[.61,.2],[.61,.73],[.29,.73]],
        [[.4,.35],[.47,.35],[.47,.49],[.4,.49]]
      ]]
    }}
  ]});
  const movedFrame=await frame(moved);
  assert.notDeepEqual(movedFrame,editedFrame,'the luminosity anchor follows a feathered move');
  const transformed=await api(paint+'/commands',{revision:moved.revision,operations:[
    {op:'transformUV',id:source.id,transform:{
      rect:[.37,.22,.6,.61],offset:[.155,.084],scale:[-.81,.74],angle:-9,copy:true,interpolation:'nearest'
    }},
    {op:'transformUV',id:source.id,transform:{
      rect:[.26,.29,.34,.41],offset:[1.3,0],scale:[1,1],angle:0,interpolation:'linear'
    }},
    ...Array.from({length:64},(_,i)=>({op:'stroke',target:'material',id:source.id,stroke:{
      uv:true,radius:.0024,hardness:.36,opacity:.74,erase:false,channels,values,stamps:[[.21+.006*i,.79,.43]]
    }}))
  ]});
  const history=transformed.paint.layers.find(l=>l.id===source.id).strokes;
  const compressed=history.filter(stroke=>stroke.strokeBlock)
    .flatMap(stroke=>unpackStrokeBlock(stroke,{spatial:true}));
  assert.equal(compressed.filter(stroke=>stroke.transformUV).length,3);
  assert.deepEqual(await frame(await api(paint+'/undo',{revision:transformed.revision})),movedFrame);
  const undone=await api(url);
  const transformedAgain=await api(paint+'/redo',{revision:undone.revision});
  assert.deepEqual(transformedAgain.paint,transformed.paint);
  await page.reload();
  const reopenedTransform=await api(url);
  assert.deepEqual(reopenedTransform.paint,transformed.paint);
  const transformedBake=await bake(reopenedTransform,'transformed-paint-and-anchors');
  assert.notDeepEqual(transformedBake.paintReport.files,editedBake.paintReport.files);
  assert.equal(transformedBake.paintReport.protectedTexelsWritten,0);
  assert.equal(transformedBake.paintReport.conflictTexelsWritten,0);
  console.log('Feathered affine move, nearest mirrored copy, atlas clipping, compressed edits and both anchors match the 4K reference.');
  console.log('Panel anchor verified: covered texels after 3 pointer strokes at 256 px:',totals.join(', '),'red luminance: 54');
  return {colorUrl:result.colorUrl,mask:frames[2],material};
}
