// node tests/workspace-appearance-integration.mjs --drawing-receipt-m01
// ARACHNE_DRAWING_PROFILE=1 measures packed 8K brush and thumbnail submissions.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {packedBrushes} from './drawing-history-fixture.mjs';
import {mergeDrawingReceipt} from '../public/drawing-receipt.mjs';

export async function checkDrawingReceipt({browser,origin,api,id,evidence,data}){
  const base='/api/projects/'+id,command=base+'/paint/commands';
  const original=await api(base);
  const profile=process.env.ARACHNE_DRAWING_PROFILE==='1';
  const seed=await api(command,{revision:original.revision,operations:packedBrushes(profile?96:12)});
  const strokes=doc=>doc.paint.imageDocuments.history8k.layers.find(l=>l.id==='ink').strokes;
  const screen=origin+'/paint.html?project='+id;
  const page=await browser.newPage({viewport:{width:1480,height:940}});
  const oldTab=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(18000);
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const cv=ed.getByLabel('图像文档画布',{exact:true});
  async function open(){
    await page.goto(screen);
    await page.locator('[data-area-mode=drawing]').click();
    await cv.waitFor();
    await page.locator('[data-flow="image.select.ink"]').click();
    await ed.getByRole('button',{name:'画笔',exact:true}).click();
  }
  async function dot(x){
    const box=await cv.boundingBox();
    await page.mouse.click(box.x+x*box.width,box.y+.7*box.height);
  }
  async function paint(before,x){
    const wait=page.waitForResponse(r=>r.url().includes(command)&&!!r.request().postDataJSON().strokeRequestId);
    await dot(x);
    const res=await wait;
    assert.ok(res.ok(),String(res.status()));
    assert.equal(new URL(res.url()).searchParams.get('receipt'),'drawing');
    const payload=await res.body();
    const doc=await api(base);
    const full=Buffer.byteLength(JSON.stringify(doc));
    assert.deepEqual(await mergeDrawingReceipt(before,JSON.parse(payload)),doc);
    assert.ok(payload.length<full/3);
    assert.equal(strokes(doc).length,strokes(before).length+1);
    console.log('PASS compressed drawing reply',payload.length,'of',full,'bytes at revision',doc.revision);
    return {doc,request:res.request().postDataJSON()};
  }
  async function profileBrush(){
    await page.addInitScript(()=>{
      const stringify=JSON.stringify,wire=globalThis.brushStats={};
      JSON.stringify=(value,...args)=>{
        const text=stringify(value,...args);
        const bind=value?.check==='bind'&&value.domain==='image';
        if(bind||value?.plan?.layer?.id==='ink'){
          const key=bind?'bind':'thumbnail';
          wire[key]=Math.max(wire[key]??0,text.length);
        }
        return text;
      };
    });
    await open();
    await page.waitForFunction(()=>globalThis.brushStats.thumbnail>0);
    await page.evaluate(()=>{brushStats.thumbnail=0;});
    const settled=[];
    for(let i=0;i<5;i++){
      const response=page.waitForResponse(r=>r.url().includes(command)&&!!r.request().postDataJSON().strokeRequestId);
      const begin=performance.now();
      await dot(.2+i*.1);
      assert.ok((await response).ok());
      await ed.locator('.document-image-stage[data-pending-strokes="0"]').waitFor();
      settled.push(Math.round(performance.now()-begin));
    }
    const {bind,thumbnail}=await page.evaluate(()=>brushStats);
    const saved=await api(base);
    assert.deepEqual(strokes(saved).slice(0,-5),strokes(seed));
    assert.equal(strokes(saved).length,strokes(seed).length+5);
    assert.deepEqual(errors,[]);
    console.log('Brush timings in ms and largest JSON character counts',JSON.stringify({settled,bind,thumbnail}));
    assert.ok(bind>0&&bind<2048&&thumbnail>0&&thumbnail<65536);
  }
  try{
    if(profile)return await profileBrush();
    await oldTab.goto(screen);
    await oldTab.locator('[data-area-mode=drawing]').waitFor();
    await open();
    const {doc,request}=await paint(seed,.3);
    const retry=await api(command+'?receipt=drawing',request);
    assert.deepEqual(retry,doc);
    const conflict=await oldTab.evaluate(async({command,request})=>{
      delete request.strokeRequestId;
      const r=await fetch(command+'?receipt=drawing',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});
      return r.status;
    },{command,request});
    assert.equal(conflict,409);
    assert.equal((await api(base)).revision,doc.revision);
    await oldTab.close();
    const mod=process.platform==='darwin'?'Meta':'Control';
    async function travel(dir,keys,before,expected){
      await cv.focus();
      const wait=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/'+dir));
      await page.keyboard.press(mod+keys);
      const response=await wait;
      assert.ok(response.ok());
      const current=await api(base),payload=await response.body();
      assert.deepEqual(await mergeDrawingReceipt(before,JSON.parse(payload)),current);
      console.log('PASS',dir,'reply',payload.length,'of',Buffer.byteLength(JSON.stringify(current)));
      assert.deepEqual(strokes(current),strokes(expected));
      return current;
    }
    const undone=await travel('undo','+z',doc,seed);
    const redone=await travel('redo','+Shift+z',undone,doc);
    const file=path.join(data,'dots.json');
    await fs.writeFile(file,JSON.stringify([{points:[[.5,.55]],radius:30,color:'#009977',opacity:.85}]));
    const cli=process.env.ARACHNE_CLI||path.resolve(import.meta.dirname,'..',process.platform==='win32'?'arachne.exe':'arachne');
    const tx=JSON.parse(execFileSync(cli,['image','stroke','--from',file,'--document','history8k','--layer','ink',
      '--project',id,'--data-dir',data,'--if-revision',String(redone.revision),'--json'],{encoding:'utf8'}));
    const next=await api(base);
    assert.equal(tx.revision,next.revision);
    assert.equal(strokes(next).length,strokes(redone).length+1);
    await open();
    const final=await paint(next,.7);
    assert.deepEqual(strokes(final.doc).slice(0,-1),strokes(next));
    const idle=()=>ed.locator('.document-image-stage[data-pending-strokes="0"]').waitFor();
    await idle();
    // Lose a successful response. Retrying in the editor must acknowledge
    // the server receipt without drawing the dot a second time.
    const endpoint='**/paint/commands?receipt=drawing';
    await page.route(endpoint,async route=>{
      const committed=await route.fetch();
      assert.ok(committed.ok());
      await route.abort('failed');
    },{times:1});
    await dot(.22);
    const retryButton=ed.getByRole('button',{name:'重试保存笔触',exact:true});
    await retryButton.click();
    await idle();
    const recovered=await api(base);
    assert.equal(recovered.revision,final.doc.revision+1);
    assert.equal(strokes(recovered).length,strokes(final.doc).length+1);

    // Corrupt only the retained marker in transit. A fresh GET is safe here,
    // whereas submitting the operation again could double paint a stroke.
    await page.route(endpoint,async route=>{
      const response=await route.fetch();
      const json=await response.json();
      strokes(json.retainedDrawing)[0].strokeBlock.sha256='incorrect';
      await route.fulfill({response,json});
    },{times:1});
    const reload=page.waitForResponse(r=>r.url()===origin+base&&r.request().method()==='GET');
    await dot(.82);
    assert.ok((await reload).ok());
    await idle();
    const refreshed=await api(base);
    assert.equal(refreshed.revision,recovered.revision+1);
    assert.deepEqual(strokes(refreshed).slice(0,-1),strokes(recovered));
    await page.screenshot({path:path.join(evidence,'drawing-receipt.png')});
    assert.deepEqual(errors,[]);
    const batch=await api(command+'?receipt=drawing',{revision:refreshed.revision,operations:[
      {op:'image',action:'updateLayer',documentId:'history8k',layerId:'ink',patch:{opacity:.72}},
      {op:'image',action:'addLayer',documentId:'history8k',layerId:'detail',kind:'pixel'}
    ]});
    const changed=await api(base);
    assert.deepEqual(await mergeDrawingReceipt(refreshed,batch),changed);
    assert.equal(changed.revision,refreshed.revision+1);
    console.log('PASS retry, stale tab, undo/redo, CLI stroke, browser retry and damaged receipt recovery');
  }finally{await oldTab.close();await page.close();}
}
