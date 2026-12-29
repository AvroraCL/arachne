import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const revision=async()=> (await (await fetch(url)).json()).revision;
  const layout=async()=>{
    const response=await fetch(url+'/paint/mesh-edit',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:await revision(),preview:true,uvMaterial:'Porcelain',uvSet:0})});
    assert.ok(response.ok);
    return (await response.json()).layout;
  };
  const original=await layout(),initial=await revision();
  await a.load(project);await a.key('Home');await a.key('4');await a.key('a');
  const box=await a.editor.getByLabel('UV 画布').boundingBox();
  const x=box.x+box.width*.4,y=box.y+box.height*.45;
  await page.mouse.move(x,y);
  const summary=await a.summary.textContent(),notice=a.stage.locator('.uv-notice');
  const keys=async(...list)=>{for(const k of list)await a.key(k);};
  const scale=async()=>{
    await keys('s','0','.','5');
    assert.match(await notice.textContent(),/0\.5×/);
  };
  const cancel=async(label,fn)=>{
    await scale();
    await fn();
    assert.equal(await notice.textContent(),'',label);
    assert.equal(await a.summary.textContent(),summary,label);
    assert.equal(await revision(),initial,label);
    console.log('PASS UV transform cancel',label);
  };
  await cancel('Escape',()=>a.key('Escape'));
  await cancel('Undo',()=>a.key('Control+z'));
  await cancel('Window blur',()=>page.evaluate(()=>window.dispatchEvent(new Event('blur'))));
  await cancel('Focus leaves canvas',()=>a.editor.locator('.uv-toolbar button:visible').first().focus());
  await cancel('Right button press',()=>page.mouse.down({button:'right'}));
  await page.mouse.up({button:'right'});
  assert.equal(await page.getByRole('menuitem').count(),0);
  await cancel('Shift + right button',async()=>{
    await page.keyboard.down('Shift');await page.mouse.click(x,y,{button:'right'});await page.keyboard.up('Shift');
  });
  assert.deepEqual(await layout(),original);
});
