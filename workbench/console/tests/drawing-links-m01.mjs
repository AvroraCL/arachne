// node tests/workspace-appearance-integration.mjs --drawing-links-m01
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

export async function checkDrawingLinks({browser,origin,api,id,evidence,data}){
  const route='/api/projects/'+id,initial=await api(route);
  const cli=(...args)=>JSON.parse(execFileSync(path.resolve(import.meta.dirname,'..',process.platform==='win32'?'arachne.exe':'arachne'),
    ['image',...args,'--project',id,'--data-dir',data,'--json'],{encoding:'utf8'}));
  const primary=initial.source.material,other='Signal';
  assert.notEqual(primary,other);
  const image=(action,fields)=>({op:'image',action,documentId:'design',...fields});
  const bind=image('bind',{newLayerId:'ink',channel:'color'});
  const ready=await api(route+'/paint/commands',{revision:initial.revision,operations:[
    image('create',{patch:{name:'共用编号',width:512,height:512}}),
    image('addLayer',{layerId:'paper',kind:'pixel',patch:{name:'底纸'}}),
    image('addLayer',{layerId:'stripe',kind:'shape',patch:{name:'色标',shape:{kind:'rectangle',width:300,height:120,fill:'#ff5500',stroke:null,strokeWidth:0,cornerRadius:0}}}),
    bind,{op:'textureSet',name:other,edit:{...bind,newLayerId:'signal-ink'}}
  ]});
  const usage=cli('users','--document','design');
  assert.deepEqual(usage.bindings.map(b=>b.slot).sort(),[other,primary].sort());
  assert.equal(usage.revision,ready.revision);
  console.log('PASS M-01 bindings',usage.bindings);
  const page=await browser.newPage({viewport:{width:1620,height:1024}}),errors=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errors.push(e.message));
  const row=page.locator('.document-reference:visible').filter({hasText:other});
  const show=name=>page.locator('[data-area-mode='+name+']').click();
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await show('drawing');
    await row.getByText('独立').waitFor();
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(evidence,'linked-drawing.png')});
    await row.getByText('定位').click();
    await page.locator('#layers [data-layer-id="signal-ink"] .layer-select:visible').waitFor();
    await show('drawing');
    const layer=id=>page.locator('[data-image-layer-id="'+id+'"]:visible .document-layer-select');
    await layer('stripe').click();
    // Hold the real request until the user has moved to a different layer.
    const release=Promise.withResolvers();
    await page.route('**/paint/commands',async request=>{
      await release.promise;
      await request.continue();
    },{times:1});
    const sent=page.waitForRequest(req=>req.url().endsWith('/paint/commands')&&req.postData()?.includes('forkBinding'));
    await row.getByText('独立').click();
    const request=await sent;
    try{
      await layer('paper').click();
      assert.equal(await layer('paper').getAttribute('aria-pressed'),'true');
    }finally{release.resolve();}
    const res=await request.response();
    assert.ok(res.ok(),(await res.text()).slice(0,200));
    const forked=await api(route),copy=forked.paint.textureSets[other].layers.find(l=>l.id==='signal-ink').documentMaps.color;
    assert.notEqual(copy,'design');
    assert.equal(forked.paint.layers.find(l=>l.id==='ink').documentMaps.color,'design');
    assert.deepEqual(forked.paint.imageDocuments[copy].layers,forked.paint.imageDocuments.design.layers);
    assert.equal(forked.revision,ready.revision+1);
    await page.locator('.document-tab[data-document-id="'+copy+'"]').waitFor();
    assert.equal(await page.locator('.document-tab[data-document-id="design"] [role=tab]').getAttribute('aria-selected'),'true');
    assert.equal(await layer('paper').getAttribute('aria-pressed'),'true');
    console.log('PASS late fork receipt preserves the newer image layer selection');
    const live=async(revision,textureSet)=>{
      const r=await fetch(origin+route+'/paint/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
        body:JSON.stringify({revision,resolution:256,textureSet,format:'legacy'})});
      assert.ok(r.ok,r.ok?'':await r.text());
      const pixels=Buffer.from(await r.arrayBuffer());
      assert.equal(pixels.length,256*256*6);
      return pixels;
    };
    const original=await live(forked.revision,primary),signal=await live(forked.revision,other);
    const edited=await api(route+'/paint/commands',{revision:forked.revision,operations:[
      image('updateLayer',{documentId:copy,layerId:'stripe',patch:{opacity:0}})
    ]});
    assert.ok(original.equals(await live(edited.revision,primary)));
    assert.ok(!signal.equals(await live(edited.revision,other)));
    const reverted=await api(route+'/paint/undo',{revision:edited.revision});
    assert.ok(signal.equals(await live(reverted.revision,other)));
    console.log('PASS M-01 live pixels isolated and restored');
    const undo=await api(route+'/paint/undo',{revision:reverted.revision});
    assert.equal(undo.paint.textureSets[other].layers.find(l=>l.id==='signal-ink').documentMaps.color,'design');
    assert.ok(!undo.paint.imageDocuments[copy]);
    const next=cli('fork','--document','design','--layer','ink','--channel','color','--slot',primary,'--if-revision',String(undo.revision));
    assert.equal(cli('users','--document',next.document).bindings[0].slot,primary);
    assert.equal(cli('users','--document','design').bindings[0].slot,other);
    assert.deepEqual(errors,[]);
    console.log('PASS M-01 navigate, isolate single channel, undo and refork through CLI');
  }catch(error){
    console.log(errors,(await page.locator('body').innerText()).slice(-630));
    await page.screenshot({path:path.join(evidence,'linksFailure.png')});
    throw error;
  }finally{await page.close();}
}
