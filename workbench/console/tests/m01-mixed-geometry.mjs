import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=modeling]:enabled').click({timeout:45000});
  const area=page.locator('.editor-area[data-editor=viewport]:visible').first();
  const view=area.locator('.editor-viewport[data-state=ready]'),canvas=view.locator('canvas').first();
  const ready=area.getByRole('button',{name:'建模选择',exact:true});
  const key=k=>page.keyboard.press(k);
  await canvas.waitFor({timeout:45000});await canvas.click();
  await canvas.press('Tab');await until(()=>ready.isEnabled(),'进入编辑模式');
  await key('3');await canvas.click();
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const before=await read(),requests=[];
  page.on('request',r=>{if(r.url().endsWith('/paint/mesh-edit'))requests.push(r.postDataJSON());});
  const count=async()=>Number(await view.getAttribute('data-element-count'));
  await canvas.press('Control+=');
  assert.ok(await count()>1);
  await canvas.press('x');await page.getByRole('menuitem',{name:'仅面（保留边）',exact:true}).click();
  const saved=n=>until(async()=> (await read()).revision===before.revision+n&&await ready.isEnabled(),'保存 '+n);
  await saved(1);await canvas.waitFor();await canvas.hover();
  for(const k of ['2','a'])await canvas.press(k);
  const lines=await count();
  await canvas.press('1');const vertices=await count();
  await canvas.press('2');assert.equal(await count(),lines,'顶点转边保留松散边');
  await canvas.press('1');assert.equal(await count(),vertices,'共用端点只选一次');
  for(const k of ['2','Shift+3','a'])await canvas.press(k);
  const mixed=await count(),history=[before.source.files,(await read()).source.files];
  const gesture=async keys=>{for(const k of keys)await canvas.press(k);};
  await gesture(['g','y','1','Escape']);
  assert.equal(requests.length,1);
  for(const keys of [['g','x','0','.','0','1'],['r','z','9','0'],['s','1','.','1']]){
    await gesture([...keys,'Enter']);
    await saved(history.length);
    await until(async()=>await count()===mixed,'恢复混合选择');
    const {type,targets}=requests.at(-1).operation;
    assert.equal(type,'transformGeometry');
    const points=t=>t.vertices.map((_,i)=>t.positions.slice(i*3,i*3+3).map(n=>Math.fround(n)).join(','));
    const surface=new Set(targets.filter(t=>t.primitive>=0).flatMap(points));
    const edges=targets.filter(t=>t.primitive===-1).flatMap(points);
    assert.ok(edges.some(p=>surface.has(p)),'连接处保持重合');
    const files=(await read()).source.files;
    assert.notDeepEqual(files,history.at(-1));history.push(files);
    console.log('PASS M-01',keys[0],mixed,edges.length,surface.size);
  }
  await page.reload({waitUntil:'domcontentloaded'});
  await canvas.waitFor({timeout:45000});await canvas.hover();
  assert.deepEqual((await read()).source.files,history.pop());
  for(let i=5;history.length;i++){
    await canvas.waitFor();await canvas.hover();await canvas.press('Control+z');
    await until(async()=> (await read()).revision===before.revision+i,'撤销 '+i);
    assert.deepEqual((await read()).source.files,history.pop());
  }
  console.log('PASS M-01 mixed selection, cancel, reload and single-step undo');
});
