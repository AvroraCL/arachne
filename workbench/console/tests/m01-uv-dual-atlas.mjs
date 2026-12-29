import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  await a.load(project);
  await a.key('4');await a.key('a');
  const original=await a.summary.textContent(),copy=original.replace('UV 1','UV 2');
  await a.menu('复制为新 UV 通道');
  await until(async()=>await a.summary.textContent()===copy,'创建独立 UV 2');
  await a.key('Control+z');
  await until(async()=>await a.summary.textContent()===original,'撤销后恢复原通道选区');
  await a.key('Control+Shift+z');
  await until(async()=>await a.summary.textContent()===copy,'重做后恢复副本通道选区');
  const initial=await read();
  const menu=a.editor.locator('details.area-menu');
  await menu.locator('summary').click();
  await menu.getByRole('button',{name:'左右分割',exact:true}).click({noWaitAfter:true});
  const views=page.locator('.editor-area[data-editor=uv]:visible');
  const editor=index=>{
    const area=views.nth(index),stage=area.locator('.uv-stage'),summary=area.locator('.uv-count');
    const text=()=>summary.textContent();
    return {
      key:async key=>{await stage.focus();await page.keyboard.press(key);},
      count:async()=>Number(await stage.getAttribute('data-uv-count')),
      total:async()=>Number(/\/ (\d+)/.exec(await text())?.[1]),
      text
    };
  };
  const left=editor(0),right=editor(1);
  await until(async()=>await left.total()>0&&await right.total()>0,'左右 UV 编辑器');
  await right.key('2');await right.key('a');
  await left.key('4');await left.key('a');
  const check=async step=>{
    await until(async()=>await left.total()>0&&await right.total()>0,'读取两个视图 '+step);
    const state=await Promise.all([left.text(),right.text()]);
    console.log(step,...state);
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-atlas-'+step+'.png'});
    assert.equal(await left.count(),await left.total(),'the selected islands must follow every new chart');
    assert.equal(await right.count(),await right.total(),'all selected edges include both sides of new seams');
    return state;
  };
  const before=await check('before');
  const dialog=page.locator('.uv-atlas-dialog');
  const apply=async name=>{
    await a.menu(name);
    await dialog.locator('[type=submit]:enabled').click({timeout:30000});
    await dialog.waitFor({state:'detached'});
    return check(name);
  };
  const pack=await apply('自动打包');
  const unwrap=await apply('自动展开');
  assert.notDeepEqual(unwrap,pack);
  const travel=async(view,key,revision,state)=>{
    await view.key(key);
    await until(async()=>(await read()).revision===initial.revision+revision,'UV 历史 '+revision);
    await until(async()=>await left.text()===state[0]&&await right.text()===state[1],'两个视图恢复 '+revision);
    await check(revision);
  };
  await travel(right,'Control+z',3,pack);
  await travel(left,'Control+z',4,before);
  assert.deepEqual((await read()).source.files,initial.source.files);
  await travel(left,'Control+Shift+z',5,pack);
  await travel(right,'Control+Shift+z',6,unwrap);
  console.log('PASS M-01 independent UV charts and seam edges through packing, unwrapping and history');
});
