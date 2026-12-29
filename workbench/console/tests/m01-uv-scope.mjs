import assert from 'node:assert/strict';
import {stitchCandidates} from '../public/uv-stitch.mjs';
import {uvTopology} from '../public/uv-topology.mjs';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until,ctx,ui})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  const original=await read();
  const layout=async()=>{
    const response=await fetch(url+'/paint/mesh-edit',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,preview:true,uvMaterial:'Porcelain',uvSet:0})});
    assert.ok(response.ok);
    return (await response.json()).layout;
  };
  const before=await layout();
  await a.load(project);
  await a.editor.locator('.uv-toolbar button:visible').filter({hasText:/^视图$/}).first().click();
  await page.getByRole('menuitem',{name:'固定当前贴图',exact:true}).click();
  const view=page.locator('.editor-area[data-editor=viewport]:visible .editor-viewport[data-state=ready]').first();
  const canvas=view.locator('canvas').first();
  const rows=page.getByLabel('场景物体列表',{exact:true}).locator('[data-scene-object-id]:visible');
  const visible=await rows.evaluateAll(list=>list.map(row=>Number(row.dataset.sceneObjectId)));
  const matching=visible.find(id=>before.some(p=>p.node===id));
  const other=visible.find(id=>!before.some(p=>p.node===id));
  const uvCount=async()=>Number(await a.stage.getAttribute('data-uv-count'));
  const meshCount=async()=>Number(await view.getAttribute('data-element-count'));
  const owners=async()=>JSON.parse(await view.getAttribute('data-object-selection'));
  const shot=async name=>{
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-'+name+'.png'});
  };

  const edit=async id=>{
    await rows.nth(visible.indexOf(id)).locator('.editor-layer-name').click();
    await canvas.hover();await canvas.press('Tab');
    await until(()=>page.getByRole('button',{name:'建模选择',exact:true}).isEnabled(),'进入编辑模式');
    await canvas.press('3');await canvas.press('a');
    await until(async()=>await meshCount()>0,'全选模型上的面');
    assert.deepEqual(await owners(),[id]);
  };
  await a.key('4');await a.key('a');
  const manual=await a.summary.textContent();
  const sync=a.editor.getByRole('button',{name:'同步选择',exact:true});
  await edit(matching);
  await shot('manual-uv');
  console.log('manual',manual,await a.summary.textContent(),await meshCount());
  assert.equal(await a.summary.textContent(),manual);
  await sync.click();
  assert.equal(await uvCount(),await meshCount());
  const faces=await meshCount();
  await a.key('Control+i');
  assert.equal(await meshCount(),0,'invert excludes every other editable object');
  await a.key('a');
  assert.equal(await meshCount(),faces);
  assert.deepEqual(await owners(),[matching]);
  await canvas.hover();await canvas.press('Tab');
  await edit(other);
  const n=await meshCount();
  for(const key of ['a','Control+i','Alt+a']){
    await a.key(key);
    assert.deepEqual(await owners(),[other]);
    assert.equal(await meshCount(),n);
    assert.equal(await uvCount(),0);
    assert.match(await a.stage.locator('.uv-notice').textContent(),/当前贴图没有编辑中物体/);
  }
  await shot('scope-uv-after');
  assert.equal((await read()).revision,original.revision);
  console.log('PASS M-01 pinned UV keeps manual picks and ignores out-of-session objects',other,n);

  // The first result for this material belongs to another object. Cycling
  // should still find every eligible seam in the current edit session.
  const mesh=uvTopology(before);
  const {hits}=stitchCandidates(mesh,[4096,4096]);
  const candidates=hits.map(([i])=>mesh.nodes[mesh.edges[i].ids[0]]);
  const seamOwner=visible.find(id=>id!==candidates[0]&&candidates.includes(id));
  assert.ok(seamOwner!=null);
  const total=candidates.filter(id=>id===seamOwner).length;
  await canvas.hover();await canvas.press('Tab');
  await edit(seamOwner);
  const notice=()=>a.stage.locator('.uv-notice').textContent();
  for(const [key,index] of [['Alt+v',1],['Alt+Shift+v',total]]){
    await a.key(key);
    await until(async()=>!(await notice()).includes('正在查找'),'限定编辑物体的缝合候选');
    assert.ok((await notice()).startsWith(index+' / '+total+'　'),await notice());
    assert.equal(await uvCount(),1);assert.equal(await meshCount(),1);
    assert.deepEqual(await owners(),[seamOwner]);
  }
  const [edge]=hits[candidates.lastIndexOf(seamOwner)];
  const [[u,v],[x,y]]=mesh.edges[edge].ids.map(id=>mesh.points[id]);
  const image=a.editor.getByLabel('UV 画布');
  const checkFrame=async covered=>{
    const box=await image.boundingBox(),stage=await a.stage.boundingBox();
    const dx=box.x+(u+x)*box.width/2-stage.x-(stage.width-covered)/2;
    const dy=box.y+(v+y)*box.height/2-stage.y-stage.height/2;
    assert.ok(Math.hypot(dx,dy)<1,'selected seam offset '+dx+', '+dy);
  };
  await checkFrame(0);
  await shot('uv-seam-search');
  const framed=await image.boundingBox();
  await a.key('n');
  const panel=a.editor.getByRole('complementary',{name:'UV 侧栏'});
  await panel.waitFor({state:'visible'});
  assert.deepEqual(await image.boundingBox(),framed,'opening the sidebar alone must not move the image');
  await a.key('f');
  await checkFrame((await panel.boundingBox()).width);
  await shot('uv-seam-open');
  await a.key('n');await a.key('f');
  await checkFrame(0);
  console.log('PASS M-01 synced stitch search cycles only editable seams',seamOwner,total);

  const fallback=await ctx.newPage(),b=ui(fallback);
  await fallback.route('**/viewport/topology',route=>route.abort());
  await b.load(project);
  const row=fallback.locator('[data-scene-object-id="'+matching+'"]:visible .editor-layer-name').first();
  await row.click();
  const link=b.editor.getByRole('button',{name:'同步选择',exact:true});
  if(await link.getAttribute('aria-pressed')!=='true')await link.click();
  await until(async()=>Number(await b.stage.getAttribute('data-uv-count'))>0,'物体 UV 已关联');
  const surface=fallback.locator('.editor-area[data-editor=viewport]:visible .editor-viewport[data-state=ready] canvas').first();
  await surface.hover();await surface.press('Tab');
  await until(()=>fallback.getByRole('button',{name:'建模选择',exact:true}).isEnabled(),'降级编辑模式');
  const count=()=>b.stage.getAttribute('data-uv-count');
  assert.equal(await count(),'0');
  await b.key('a');
  assert.equal(await count(),'0');
  assert.match(await b.stage.locator('.uv-notice').textContent(),/网格拓扑不可用/);
  if(process.env.ARACHNE_UV_PROOF)await fallback.screenshot({path:process.env.ARACHNE_UV_PROOF+'-topology-fail.png'});
  await link.click();await b.key('a');
  assert.ok(Number(await count())>0,'independent UV editing remains available');
  assert.equal((await read()).revision,original.revision);
  await fallback.close();
  console.log('PASS M-01 fallback mesh cannot sync stale or full-material UV picks');
});
