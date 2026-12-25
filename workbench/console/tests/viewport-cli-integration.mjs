import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {textureLayout} from '../public/texture-layout.mjs';

// Area commands rebuild the layout in place. A slow software redraw can
// block Playwright's navigation check long after the click was delivered.
// Click once, then check the new layout and its actual frames below.
async function areaCommand(editor,name){
  const menu=editor.locator('details.area-menu');
  const click={timeout:30000,noWaitAfter:true};
  await menu.locator('summary').click(click);
  await menu.getByRole('button',{name,exact:true}).click(click);
}

async function confirmDraws(page,expected,stage){
  const start=Date.now();
  const count=await page.evaluate(async()=>{
    const {waitForViewportDraws}=await import('/ui-controls.mjs');
    return waitForViewportDraws(AbortSignal.timeout(60000));
  });
  assert.equal(count,expected,stage);
  console.log(stage,'完成绘制',count,'个视口，等待',Date.now()-start,'ms');
}

export async function waitForPaintedViewport(page,before,stage){
  const editor=page.locator('.editor-area[data-editor=viewport]:visible').first();
  // "ready" refers to geometry. Wait for the saved material on the actual
  // canvas before queuing view changes on slower software renderers.
  const layout=textureLayout(before,before.source.material);
  const color=layout.tiles.length?'':'[data-texture-color="'+Math.min(4096,layout.size)+'"]';
  const painted='.editor-viewport[data-state=ready][data-rendered-paint-draft="false"]'+
    '[data-rendered-paint-revision="'+before.revision+'"]'+color;
  await editor.locator(painted).waitFor({timeout:40000});
  await confirmDraws(page,1,stage);
  return painted;
}

export async function verifyViewport({page,invoke,doc,folder,out}){
  const modeling=page.locator('[data-area-mode=modeling]');
  await modeling.click({noWaitAfter:true,timeout:30000});
  await modeling.and(page.locator('[aria-pressed="true"]')).waitFor({timeout:30000});
  const editor=page.locator('.editor-area[data-editor=viewport]:visible').first();
  const canvas=editor.locator('.editor-viewport[data-state=ready]');
  await canvas.waitFor({timeout:30000});
  const vp=async(...args)=>{
    const r=await invoke('viewport',...args);
    assert.equal(r.passed,true,r.error);
    return r;
  };
  const before=await doc(),list=await vp('list','--limit','3');
  const painted=await waitForPaintedViewport(page,before,'重开');
  const [a,b,c]=list.objects;
  assert.ok(a&&b&&c&&list.model);
  assert.equal(list.revision,before.revision);
  const ids=[a.id,b.id],arg=ids.join(',');
  const file=path.join(folder,'视口 清单.json');
  await fs.writeFile(file,JSON.stringify([...ids,a.id]));
  const check=await vp('isolate','--from',file,'--dry-run');
  assert.deepEqual(check.targets,ids);
  assert.equal(check.local,false);
  const selected=await vp('select','--from',file,'--if-revision',String(list.revision),'--if-model',list.model);
  assert.deepEqual(selected.selection,ids);
  await fs.writeFile(file,JSON.stringify(selected));
  for(const args of [['select','--ids',arg+',2147483647'],['isolate','--if-revision','999999'],
    ['clear','--if-model','outdated'],['hide','--area','missing'],['show'],['hide','--match','no-match-999999']]){
    assert.equal((await invoke('viewport',...args)).passed,false,args.join(' '));
  }
  assert.deepEqual((await vp('status')).views[0].selection,ids);
  assert.deepEqual((await vp('remove','--ids',String(a.id))).selection,[b.id]);
  assert.deepEqual((await vp('add','--name',a.name)).selection,[b.id,a.id]);
  assert.deepEqual((await vp('toggle','--ids',arg)).selection,[]);
  const hidden=await vp('hide','--ids',String(c.id));
  assert.equal(hidden.counts.visible,list.counts.visible-1);
  assert.equal((await invoke('viewport','select','--ids',a.id+','+c.id)).passed,false);
  const isolated=await vp('isolate','--from',file);
  assert.equal(isolated.local,true);
  assert.equal(isolated.counts.visible,2);
  assert.deepEqual(JSON.parse(await canvas.getAttribute('data-object-selection')),ids);
  const next=await vp('isolate','--ids',String(b.id));
  assert.equal(next.counts.visible,1);
  assert.equal((await vp('exit-local')).counts.visible,hidden.counts.visible);
  assert.equal((await vp('exit-local')).local,false);
  assert.equal((await vp('show','--ids',String(c.id))).counts.visible,list.counts.visible);
  assert.equal((await vp('hide-unselected','--ids',arg)).counts.visible,2);
  assert.equal((await vp('show-all')).counts.visible,list.counts.visible);
  assert.equal((await vp('all')).selection.length,list.counts.visible);
  assert.equal((await vp('invert')).selection.length,0);
  await vp('frame','--ids',arg);
  await fs.writeFile(file,JSON.stringify({version:1,steps:[
    {op:'objects',value:{action:'isolate',ids}},
    {op:'assert',path:'viewport.local',equals:true},
    {op:'assert',path:'viewport.counts.visible',equals:2},
    {op:'objects',value:{action:'exit-local'}},
    {op:'objects',value:{action:'clear'}}
  ]}));
  const flow=await invoke('run','--from',file);
  assert.ok(flow.passed,flow.error);
  assert.equal((await doc()).revision,before.revision);
  assert.deepEqual((await vp('status')).views[0].selection,[]);
  await confirmDraws(page,1,'选择与恢复');
  await areaCommand(editor,'左右分割');
  const second=page.locator('.editor-area[data-editor=viewport]:visible').nth(1);
  await second.waitFor({state:'visible',timeout:30000});
  await Promise.all([editor,second].map(view=>view.locator(painted).waitFor({timeout:60000})));
  await confirmDraws(page,2,'分屏');
  await page.screenshot({path:path.join(out,'viewport','split.png'),timeout:60000});
  console.log('已核对双视口帧和材质',await second.locator(painted).getAttribute('data-texture-color'));
  const views=(await vp('status')).views;
  assert.equal(views.length,2);
  assert.match((await invoke('viewport','isolate','--ids',arg)).error,/--area/);
  const area=views[1].area;
  assert.equal((await vp('isolate','--ids',arg,'--area',area)).counts.visible,2);
  const split=(await vp('status')).views;
  assert.deepEqual(split.map(v=>v.local),[false,true]);
  assert.equal(split[0].counts.visible,list.counts.visible);
  await vp('exit-local','--area',area);
  await vp('clear','--area',area);
  // Restoring the full M-01 scene in two software-rendered viewports can
  // outlast the CLI reply. Wait for the cleared view and real, stable controls.
  const redraw={timeout:30000};
  await second.locator('.editor-viewport[data-state=ready][data-object-selection="[]"]:not([data-local-view])').waitFor(redraw);
  await confirmDraws(page,2,'退出独显');
  await areaCommand(second,'关闭区域');
  await second.waitFor({...redraw,state:'detached'});
  await editor.locator(painted).waitFor({timeout:60000});
  await confirmDraws(page,1,'关闭分屏');
  assert.equal((await vp('status')).views.length,1);
  assert.equal((await doc()).revision,before.revision);
  console.log('视口批量选择、预检、独显、显隐恢复、多视口、脚本回读与工程修订保护通过');
}
