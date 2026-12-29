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
  const footer=a.editor.locator('.editor-shortcut-hints'),globalHints=page.locator('.workbench-status [data-stat=hints]');
  const shot=async name=>{
    if(process.env.ARACHNE_TRANSFORM_PROOF)await page.screenshot({path:process.env.ARACHNE_TRANSFORM_PROOF+'-uv-'+name+'.png'});
  };
  await keys('s','0');
  await shot('error');
  for(const line of [footer,globalHints]){
    assert.match(await line.textContent(),/回删/);
    assert.doesNotMatch(await line.textContent(),/确认|清空输入|UV 菜单|侧栏/);
  }
  await keys('Enter','.','5');
  await shot('valid');
  for(const line of [footer,globalHints]){
    assert.match(await line.textContent(),/Enter.*空格.*确认.*Esc.*右键.*取消/);
    assert.doesNotMatch(await line.textContent(),/回删|UV 菜单|侧栏/);
  }
  await a.key('Escape');
  assert.match(await footer.textContent(),/侧栏/);
  assert.match(await globalHints.textContent(),/UV 菜单/);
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
  const corners=parts=>parts.flatMap(p=>p.corners.map(i=>p.vertices[i]));
  const src=corners(original),center=[0,1].map(axis=>{
    const values=src.map(point=>point[axis]);
    return (Math.min(...values)+Math.max(...values))/2;
  });
  const saved=async(step,expected)=>{
    await until(async()=>await revision()===initial+step&&
      (await a.summary.textContent())===summary&&!(await notice.textContent()),'UV 变换保存');
    const actual=corners(await layout());
    assert.equal(actual.length,src.length);
    for(const [i,point] of actual.entries())assert.deepEqual(point,expected(src[i]).map(Math.fround),'corner '+i);
  };
  await keys('s','x','0','.','5');
  assert.match(await notice.textContent(),/缩放 U  /);
  await a.key('c');
  assert.match(await notice.textContent(),/缩放 UV  0\.5×/);
  await a.key('Space');
  assert.doesNotMatch(await notice.textContent(),/缩放/);
  const half=point=>point.map((v,i)=>(v+center[i])/2);
  await saved(1,half);
  await keys('g','y','-','0','.','0','1');
  assert.match(await notice.textContent(),/移动 V  -0\.01 UV/);
  await a.key('Control+z');
  await saved(1,half);
  await keys('g','y','-','0','.','0','1','Enter');
  await saved(2,point=>{
    const [u,v]=half(point).map(Math.fround);
    return [u,v+.01];
  });
  const travel=async step=>{
    await a.key('Control+z');
    await until(async()=>await revision()===initial+step&&/^UV 1/.test(await a.summary.textContent()),'UV 撤销');
  };
  await travel(3);
  const restored=corners(await layout());
  for(const [i,point] of restored.entries())assert.deepEqual(point,half(src[i]).map(Math.fround));
  await travel(4);
  assert.deepEqual(await layout(),original);
  console.log('PASS M-01 numeric scaling, local V, modal undo and project undo',src.length,'corners');
});
