import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const original=await read();
  const count=async()=>Number(await a.stage.getAttribute('data-uv-count'));
  const keys=async(...list)=>{for(const key of list)await a.key(key);};
  const shot=async name=>{
    if(process.env.ARACHNE_UV_PROOF)await a.editor.screenshot({path:process.env.ARACHNE_UV_PROOF+'-'+name+'.png'});
  };
  await a.load(project);
  const note=a.stage.locator('.uv-notice');
  await keys('1','a');
  const total=await count();
  assert.ok(total>2);
  await keys('Alt+a','Alt+v');
  await until(async()=>/V 预览缝合/.test(await note.textContent()),'定位接缝');
  await keys('p','1');
  assert.equal(await a.pins(),2);
  assert.equal(await count(),2);
  await keys('Control+i');
  assert.equal(await count(),total-2);
  await keys('Shift+p');
  await shot('added-pins');
  assert.equal(await count(),total,'select pinned must retain unpinned vertices');
  await keys('Alt+a','Shift+p');
  assert.equal(await count(),2);
  await keys('Alt+p');
  assert.equal(await a.pins(),0);
  assert.equal((await read()).revision,original.revision);
  console.log('PASS M-01 pin seam, select complement, add pinned points and unpin without writing the project',total);
});
