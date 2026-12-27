import {arachneCliPath} from '../paint-tools.mjs';
// node tests/workspace-appearance-integration.mjs --render-drawing-m01
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {idFrame,checkMatte,addMatte} from './render-id-m01.mjs';

export async function checkRenderDrawing({browser,origin,api,id,evidence,until,data}){
  const cli=(...args)=>JSON.parse(execFileSync(arachneCliPath(),
    ['image',...args,'--project',id,'--data-dir',data,'--json'],{encoding:'utf8',stdio:'pipe'}));
  const route='/api/projects/'+id,doc=await api(route);
  const camera={projection:'perspective',eye:[1.5,1.3,1.7],target:[0,.37,.06],up:[0,1,0],fov:38,orthoHeight:1.55};
  async function render(revision,view,pngSpace='srgb',multi=false){
    const submitted=await api(route+'/paint/render',{revision,requestId:'render-into-drawing-'+revision,
      settings:{width:384,height:256,samples:2,transparent:true,camera:view,bitDepth:16,...(multi?{fileFormat:'OPEN_EXR',multilayer:true}:{fileFormat:'PNG',pngSpace})}});
    return until(async()=>{
      const current=await api(route+'/jobs/'+submitted.id);
      if(['failed','interrupted','cancelled'].includes(current.status))throw Error(current.error);
      return current.status==='completed'&&current;
    },'M-01 渲染',180000);
  }
  const job=await render(doc.revision,camera);
  console.log('PASS render',job.renderUrl);
  const page=await browser.newPage({viewport:{width:1680,height:1000}}),errors=[];
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=modeling]').click();
    await page.locator('.editor-area[data-editor=viewport]:visible').first().getByRole('button',{name:'编辑器类型',exact:true}).click();
    await page.getByRole('listbox').getByRole('option',{name:'渲染结果',exact:true}).click();
    const draw=page.getByRole('button',{name:'送至绘制',exact:true});
    await until(()=>draw.isEnabled(),'渲染图加载');
    const toggled=await draw.evaluate(button=>{
      button.click();
      const caption=button.textContent;
      button.click();
      return caption;
    });
    assert.equal(toggled,'取消置入');
    await page.getByText('已取消置入',{exact:true}).first().waitFor();
    assert.equal((await api(route)).revision,doc.revision);
    const response=page.waitForResponse(res=>res.url().endsWith('/paint/render-to-image'));
    await page.getByRole('button',{name:'送至绘制'}).click();
    const result=await response;
    assert.ok(result.ok(),result.ok()?'':(await result.text()).slice(0,220));
    const {documentId,layerId,asset}=await result.json(),saved=await api(route);
    const image=saved.paint.imageDocuments[documentId];
    assert.deepEqual([image.width,image.height],[384,256]);
    assert.equal(image.bitDepth,16);
    assert.equal(image.layers.find(l=>l.kind==='image').asset,asset.id);
    assert.equal(image.layers.find(l=>l.id===layerId).kind,'pixel');
    assert.equal(saved.revision,doc.revision+1);
    assert.deepEqual(saved.paint.layers,doc.paint.layers);
    await page.locator('.document-image-stage:visible').waitFor();
    await page.getByText(image.name,{exact:true}).filter({visible:true}).first().waitFor();
    const comparison=await page.evaluate(async urls=>{
      const pixels=await Promise.all(urls.map(async url=>{
        const bitmap=await createImageBitmap(await (await fetch(url)).blob());
        const canvas=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=canvas.getContext('2d');
        ctx.drawImage(bitmap,0,0);
        return ctx.getImageData(0,0,bitmap.width,bitmap.height).data;
      }));
      return {visible:pixels[0].some((v,i)=>i%4===3&&v>0),
        identical:pixels[0].every((v,i)=>v===pixels[1][i])};
    },[job.renderUrl,route+'/paint/assets/'+asset.id]);
    assert.deepEqual(comparison,{visible:true,identical:true});
    const stale=await fetch(origin+route+'/paint/render-to-image',{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,jobId:job.id})});
    assert.equal(stale.status,409);
    assert.equal((await api(route)).revision,saved.revision);
    await page.screenshot({path:path.join(evidence,'render-drawing.png')});
    const base=image.layers.find(l=>l.kind==='image');
    const edited=await api(route+'/paint/commands',{revision:saved.revision,operations:[
      {op:'image',documentId,layerId:base.id,action:'updateLayer',patch:{rotation:10,x:.48,opacity:.72}},
      {op:'image',documentId,layerId,action:'stroke',target:'pixels',stroke:{uv:true,stamps:[[.49,.5]],radius:14/4096,
        opacity:1,hardness:1,flow:1,spacing:.18,color:'#ff8800',erase:false}}
    ]});
    const next=await render(edited.revision,{...camera,eye:[-1.5,1.3,1.7]},'display-p3');
    await page.reload();
    await page.locator('[data-area-mode=modeling]').click();
    await page.locator('.render-result-image[src="'+next.renderUrl+'"]:visible').first().waitFor();
    const compare=page.getByRole('button',{name:'对照',exact:true});
    await compare.click();
    const wipe=page.getByRole('slider',{name:'渲染对照分隔线'});
    await wipe.waitFor();
    await wipe.press('Shift+ArrowLeft');
    assert.equal(await wipe.getAttribute('aria-valuenow'),'40');
    await wipe.dblclick();
    assert.equal(await wipe.getAttribute('aria-valuenow'),'50');
    await compare.click();
    await wipe.waitFor({state:'hidden'});
    console.log('PASS compare rendered frames before sending to drawing');
    await page.getByRole('button',{name:'置入画布或替换图像层'}).click();
    await page.getByRole('menuitem',{name:image.name,exact:true}).click();
    const replacement=page.waitForResponse(res=>res.url().endsWith('/paint/render-to-image'));
    await page.getByRole('menuitem',{name:'替换 '+base.name,exact:true}).click();
    const replaced=await replacement;
    assert.ok(replaced.ok(),replaced.ok()?'':(await replaced.text()).slice(0,200));
    const updated=await api(route);
    const expected=structuredClone(edited.paint.imageDocuments[documentId]);
    const newAsset=updated.paint.imageDocuments[documentId].layers.find(l=>l.id===base.id).asset;
    assert.notEqual(newAsset,asset.id);
    const png=Buffer.from(await (await fetch(origin+route+'/paint/assets/'+newAsset)).arrayBuffer());
    assert.equal(png[24],16,'preserve 16-bit channels when converting Display P3 to sRGB');
    expected.layers.find(l=>l.id===base.id).asset=newAsset;
    assert.deepEqual(updated.paint.imageDocuments[documentId],expected);
    await page.locator('.document-image-stage:visible').waitFor();
    const revert=revision=>api(route+'/paint/undo',{revision});
    const restored=await revert(updated.revision);
    assert.deepEqual(restored.paint.imageDocuments[documentId],edited.paint.imageDocuments[documentId]);
    const resized=await api(route+'/paint/commands',{revision:restored.revision,operations:[
      {op:'image',action:'resizeImage',documentId,patch:{width:768,height:256}}
    ]});
    const added=await api(route+'/paint/render-to-image',{revision:resized.revision,documentId,jobId:next.id});
    const layers=added.document.paint.imageDocuments[documentId].layers;
    assert.equal(layers.length,image.layers.length+1);
    assert.equal(layers.find(l=>l.id===added.layerId).asset,newAsset);
    assert.deepEqual(layers.find(l=>l.id===added.layerId).stretch,[.5,1]);
    const placed=await revert(added.document.revision);
    const previous=await revert(placed.revision);
    const unpainted=await revert(previous.revision);
    const undo=await revert(unpainted.revision);
    assert.ok(!undo.paint.imageDocuments?.[documentId]);
    await page.reload();
    await page.locator('[data-area-mode=modeling]').click();
    await page.getByRole('button',{name:'置入画布或替换图像层'}).click();
    const responseLink=page.waitForResponse(res=>res.url().endsWith('/paint/render-to-image'));
    await page.getByRole('menuitem',{name:'新建关联画板'}).click();
    const linked=await (await responseLink).json();
    assert.equal(linked.document.revision,undo.revision+1);
    const board=linked.documentId,under=linked.baseLayerId;
    const drawing=await api(route+'/paint/commands',{revision:linked.document.revision,operations:[
      {op:'image',documentId:board,layerId:under,action:'updateLayer',patch:{rotation:13,opacity:.8}},
      {op:'image',documentId:board,layerId:linked.layerId,action:'stroke',target:'pixels',stroke:{uv:true,stamps:[[.49,.5]],
        radius:14/4096,opacity:1,hardness:1,flow:1,spacing:.18,color:'#ff8800',erase:false}}
    ]});
    const follow=await render(drawing.revision,{...camera,eye:[1.1,1.8,-1.2]});
    const fresh=await api(route);
    assert.equal(fresh.revision,drawing.revision+1,JSON.stringify(follow.drawingSync));
    const expectedBoard=structuredClone(drawing.paint.imageDocuments[board]);
    const bottom=expectedBoard.layers.find(l=>l.id===under);
    const changed=fresh.paint.imageDocuments[board].layers.find(l=>l.id===under);
    assert.notEqual(changed.asset,bottom.asset);
    bottom.asset=changed.asset;
    bottom.renderLink={jobId:follow.id,revision:drawing.revision};
    assert.deepEqual(fresh.paint.imageDocuments[board],expectedBoard);
    const original=await revert(fresh.revision);
    assert.deepEqual(original.paint.imageDocuments[board],drawing.paint.imageDocuments[board]);
    cli('unlink-render','--document',board,'--layer',under,'--if-revision',String(original.revision));
    const free=await api(route);
    assert.ok(!free.paint.imageDocuments[board].layers.find(l=>l.id===under).renderLink);
    const relink=cli('render','--job',follow.id,'--link','--document',board,'--layer',under,'--if-revision',String(free.revision));
    assert.equal(relink.layer,under);
    const verified=cli('layers').documents.find(item=>item.id===board).layers.find(item=>item.id===under);
    assert.equal(verified.renderLink.jobId,follow.id);
    console.log('PASS linked 16-bit underlay, fresh camera, preserve strokes and transforms, undo and unlink');
    const layered=await render(relink.revision,camera,'srgb',true);
    const pre=await api(route);
    assert.ok(layered.outputUrl&&layered.outputSha256);
    await page.reload();
    await page.locator('[data-area-mode=modeling]').click();
    await page.locator('.render-result-image[src="'+layered.renderUrl+'"]:visible').first().waitFor();
    await page.getByRole('button',{name:'置入画布或替换图像层'}).click();
    await page.getByRole('menuitem',{name:'分通道送至绘制',exact:true}).click();
    await page.getByRole('menuitem',{name:'全部通道',exact:true}).click();
    const passResponse=page.waitForResponse(res=>res.url().endsWith('/paint/render-to-image'));
    await page.getByRole('menuitem',{name:'新建关联画板',exact:true}).last().click();
    const responsePasses=await passResponse;
    const imported=await responsePasses.json();
    assert.ok(responsePasses.ok(),imported.error);
    const all=['beauty','normal','depth','shadow','object','material'];
    assert.deepEqual(imported.passes.map(p=>p.pass),all);
    assert.equal(imported.document.revision,pre.revision+1);
    const channels=imported.document.paint.imageDocuments[imported.documentId];
    assert.equal(channels.layers.length,7);
    for(const {pass,layer,asset} of imported.passes){
      const item=channels.layers.find(l=>l.id===layer);
      assert.equal(item.visible,pass==='beauty');
      assert.equal(item.renderLink.pass??'beauty',pass);
      const file=Buffer.from(await (await fetch(origin+route+'/paint/assets/'+asset)).arrayBuffer());
      if(pass!=='beauty')assert.equal(file[24],16);
    }
    await page.locator('.document-image-stage:visible').waitFor();
    await page.screenshot({path:path.join(evidence,'render-drawing-passes.png')});
    const depth=imported.passes.find(p=>p.pass==='depth');
    assert.ok(depth.depthRange[0]>0&&depth.depthRange[1]>depth.depthRange[0]);
    const frame=await idFrame(origin,layered,cli);
    const pick=await addMatte({page,layered,evidence,top:frame.top});
    const selected=pick.document.paint.imageDocuments[pick.documentId];
    assert.equal(selected.layers.length,2);
    const [beauty,overlay]=selected.layers;
    assert.equal(beauty.asset,imported.passes[0].asset);
    assert.equal(overlay.id,pick.layerId);
    assert.equal(overlay.styles.overlay.color,'#ff7a26');
    const object=frame.labels.objects[frame.top];
    assert.deepEqual(overlay.renderLink.pick,{kind:'object',name:object});
    assert.ok((await checkMatte(origin,route,frame,overlay,object,'object')).hits>0);
    const args=['render','--job',layered.id,'--document',pick.documentId,'--if-revision',String(pick.document.revision)];
    assert.throws(()=>cli(...args,'--object','missing object'));
    const tint=cli(...args,'--material','Porcelain','--color','#22aa55','--link');
    const tinted=await api(route),before=tinted.paint.imageDocuments[pick.documentId];
    const material=before.layers.find(l=>l.id===tint.layer);
    assert.equal(material.styles.overlay.color,'#22aa55');
    const initialMatte=await checkMatte(origin,route,frame,material,'Porcelain','material');
    assert.ok(initialMatte.hits>0&&initialMatte.partial>0);
    assert.equal(tinted.revision,pick.document.revision+1);
    const pair=await addMatte({page,layered,evidence,top:frame.top,batch:true});
    assert.equal(pair.document.revision,tinted.revision+1);
    const pairLayers=pair.document.paint.imageDocuments[pair.documentId].layers;
    assert.deepEqual(pairLayers.map(l=>l.asset),[beauty.asset,overlay.asset,material.asset]);
    assert.deepEqual(pairLayers.slice(1).map(l=>l.styles.overlay.color),['#ff7a26','#22aa55']);
    const back=await revert(pair.document.revision);
    assert.deepEqual(back.paint.imageDocuments,tinted.paint.imageDocuments);
    const request=['render','--job',layered.id,'--object',String(frame.top),'--if-revision',String(back.revision)];
    assert.throws(()=>cli(...request,'--object',object));
    assert.throws(()=>cli(...request,'--material','no-longer-named'));
    assert.equal((await api(route)).revision,back.revision);
    const many=cli(...request,'--material','Porcelain','--color','#331122','--color','#22ff77','--link');
    const grouped=await api(route);
    assert.equal(grouped.revision,back.revision+1);
    assert.deepEqual(many.passes.map(p=>p.asset),pairLayers.map(l=>l.asset));
    const groupedLayers=grouped.paint.imageDocuments[many.document].layers;
    assert.deepEqual(groupedLayers.slice(1).map(l=>l.styles.overlay.color),['#331122','#22ff77']);
    console.log('PASS two ID colors in one UI/CLI edit, exact single-pass pixels, rollback on missing name and duplicate ID');
    const rotated=await render(grouped.revision,{...camera,eye:[-1.5,1.3,1.7]},'srgb',true);
    const refreshed=await api(route);
    assert.equal(refreshed.revision,grouped.revision+1,rotated.drawingSync);
    const swapped=await idFrame(origin,rotated,cli),after=refreshed.paint.imageDocuments[pick.documentId];
    for(const [old,kind,label] of [[overlay,'object',object],[material,'material','Porcelain']]){
      const current=after.layers.find(l=>l.id===old.id);
      await checkMatte(origin,route,swapped,current,label,kind);
      assert.notEqual(current.asset,old.asset);
      assert.deepEqual(current.styles,old.styles);
      const batchLayer=refreshed.paint.imageDocuments[many.document].layers.find(l=>l.renderLink?.pick?.kind===kind);
      assert.equal(batchLayer.asset,current.asset);
      assert.equal(batchLayer.styles.overlay.color,kind==='object'?'#331122':'#22ff77');
    }
    for(const {pass,layer,asset} of imported.passes){
      const item=refreshed.paint.imageDocuments[imported.documentId].layers.find(l=>l.id===layer);
      assert.equal(item.renderLink.pass??'beauty',pass);
      if(['normal','depth','object'].includes(pass)){
        assert.notEqual(item.asset,asset);
        assert.equal(item.renderLink.jobId,rotated.id);
      }
    }
    const groupedPrior=await revert(refreshed.revision);
    assert.deepEqual(groupedPrior.paint.imageDocuments,grouped.paint.imageDocuments);
    const prior=await revert(groupedPrior.revision);
    assert.ok(!prior.paint.imageDocuments[many.document]);
    assert.deepEqual(prior.paint.imageDocuments[imported.documentId],channels);
    assert.deepEqual(prior.paint.imageDocuments[pick.documentId],before);
    console.log('PASS EXR ID mattes by object ID and material name, partial edges, occlusion, relink and undo');
    const subset=cli('render','--job',rotated.id,'--passes','normal,depth','--link','--if-revision',String(prior.revision));
    assert.deepEqual(subset.passes.map(item=>item.pass),['normal','depth']);
    const asData=(await api(route)).paint.imageDocuments[subset.document];
    assert.equal(asData.colorSpace,'linear');
    assert.equal(asData.bitDepth,16);
    console.log('PASS EXR drawing channels, links, second camera, undo and CLI',depth.depthRange);
    assert.deepEqual(errors,[]);
    console.log('PASS M-01 render, place, replace camera view, preserve strokes and transforms, undo');
  }finally{await page.close();}
}
