import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  const {revision,paint}=await read();
  async function edit(body){
    const result=await fetch(url+'/paint/mesh-edit',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...body})});
    if(!result.ok)throw Error(await result.text());
    return result.json();
  }
  // M-01 packs the port and starboard panels separately. Stack identical
  // UVs on the disposable copy to exercise a common shared-texture layout.
  const {layout}=await edit({preview:true,uvMaterial:'Porcelain',uvSet:0});
  const [left,right]=layout.filter(part=>/^Flank_[LR]$/.test(part.name));
  assert.deepEqual(left.corners,right.corners);
  await edit({operation:{type:'uvEdit',material:'Porcelain',keepPaint:false,
    changes:[{node:right.node,primitive:right.primitive,points:left.vertices.map(([u,v],i)=>[i,u,v])}]}});
  const at=piece=>paint.objectNames?.[piece.name]||piece.name;
  const centers=[];
  for(let i=0;i<left.corners.length;i+=3){
    const [a,b,c]=left.corners.slice(i,i+3).map(j=>left.vertices[j]);
    const area=Math.abs((a[0]-c[0])*(b[1]-c[1])-(a[1]-c[1])*(b[0]-c[0]));
    centers.push({area,u:(a[0]+b[0]+c[0])/3,v:(a[1]+b[1]+c[1])/3});
  }
  const {u,v}=centers.sort((a,b)=>b.area-a.area)[0];
  await a.load(project);
  await a.key('Home');
  const box=await a.editor.getByLabel('UV 画布').boundingBox(),x=box.x+u*box.width,y=box.y+v*box.height;
  const click=button=>page.mouse.click(x,y,{button});
  const center=()=>a.editor.locator('.uv-lines').evaluate(async(canvas,[x,y])=>{
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const r=canvas.getBoundingClientRect(),g=canvas.getContext('2d');
    return Array.from(g.getImageData((x-r.x)*canvas.width/r.width,(y-r.y)*canvas.height/r.height,1,1).data);
  },[x,y]);
  const selected=async part=>{
    const summary=await a.summary.textContent();
    console.log(summary);
    assert.ok(summary.endsWith(at(part)),at(part));
    assert.equal(await a.stage.getAttribute('data-uv-count'),'1');
  };
  for(const [key,mode] of [['4','岛'],['3','面']]){
    await a.key(key);await click('left');await selected(right);
    const single=key==='4'&&await center();
    await page.keyboard.down('Alt');await click('left');await page.keyboard.up('Alt');
    await selected(left);
    assert.ok((await a.stage.locator('.uv-notice').textContent()).includes('2 / 2'));
    await click('right');await selected(left);
    await page.getByRole('menuitem',{name:'切换重叠'+mode,exact:true}).click({timeout:4000});
    await selected(right);
    await click('right');
    await page.getByRole('menuitem',{name:'选择此处全部重叠'+mode,exact:true}).click({timeout:4000});
    assert.equal(await a.stage.getAttribute('data-uv-count'),'2');
    if(single){
      const double=await center();
      console.log('Stack fill',single,double);
      assert.equal(single[3],88);
      assert.deepEqual(double,single);
    }
  }
  assert.equal((await read()).revision,revision+1);
  const current=async()=>(await edit({preview:true,uvMaterial:'Porcelain',uvSet:0})).layout;
  const stacked=await current();
  // The context menu left a single selected face on each panel. Shift+L
  // removes only the front island, keeping the partial pick underneath.
  const count=async()=>Number(await a.stage.getAttribute('data-uv-count'));
  await page.mouse.move(x,y);
  await a.key('Shift+l');await selected(left);
  await a.key('l');
  const faces=await count();
  assert.ok(faces>1);
  assert.match(await a.summary.textContent(),/面 /);
  await a.key('l');assert.equal(await count(),faces);
  await a.key('Shift+l');assert.equal(await count(),0);
  for(const [key,label] of [['1','顶点'],['2','边'],['4','岛']]){
    await a.key(key);await a.key('l');
    assert.ok((await a.summary.textContent()).includes(label+' '));
    assert.ok(await count()>0);
    await a.key('Shift+l');assert.equal(await count(),0);
  }
  // Shift-click toggles, but Shift-drag adds even if the marquee contains
  // just one vertex. Pick an isolated screen-space point inside the canvas.
  await a.key('1');
  const points=stacked.flatMap(p=>p.vertices).map(([u,v])=>[u*box.width,v*box.height]);
  const [px,py]=points.find(([u,v],i)=>u>box.width*.25&&u<box.width*.75&&v>box.height*.25&&v<box.height*.75&&
    points.every(([s,t],j)=>i===j||Math.max(Math.abs(u-s),Math.abs(v-t))>4));
  const cx=box.x+px,cy=box.y+py;
  const marquee=async modifier=>{
    await page.keyboard.down(modifier);
    await page.mouse.move(cx-2,cy-2);await page.mouse.down();
    await page.mouse.move(cx+2,cy+2);await page.mouse.up();
    await page.keyboard.up(modifier);
  };
  await page.mouse.click(cx,cy);assert.equal(await count(),1);
  await marquee('Shift');assert.equal(await count(),1);
  await page.keyboard.down('Shift');await page.mouse.click(cx,cy);await page.keyboard.up('Shift');
  assert.equal(await count(),0);
  await marquee('Shift');assert.equal(await count(),1);
  await marquee(process.platform==='darwin'?'Meta':'Control');assert.equal(await count(),0);
  await a.key('3');await click('left');
  await page.keyboard.down('Alt');await click('left');await page.keyboard.up('Alt');
  await selected(left);
  await a.key('l');assert.equal(await count(),faces);
  await a.key('4');await selected(left);
  await a.key('ArrowRight');
  await until(async()=> (await read()).revision===revision+2&&
    (await a.summary.textContent()).endsWith(at(left)),'移动背面的岛');
  const moved=await current();
  for(const [i,part] of stacked.entries()){
    if(part.node===left.node)assert.notDeepEqual(moved[i].vertices,part.vertices);
    else assert.deepEqual(moved[i],part);
  }
  await a.key('Control+z');
  await until(async()=> (await read()).revision===revision+3,'单步撤销');
  assert.deepEqual(await current(),stacked);
  console.log('PASS M-01 stacked face → linked island → nudge → undo');

  await until(async()=>/^UV 1 /.test(await a.summary.textContent()),'恢复重叠岛');
  await a.key('4');await click('right');
  await page.getByRole('menuitem',{name:'选择此处全部重叠岛',exact:true}).click();
  assert.equal(await count(),2);
  const measurements=[];
  page.on('request',req=>{if(req.url().endsWith('/uv-panels'))measurements.push(req.postDataJSON());});
  await a.menu('从所选 UV 创建参数化图形');
  const dialog=page.locator('dialog.mk-dialog');
  const submit=dialog.locator('[type=submit]:enabled');
  await submit.waitFor({timeout:10000});
  assert.equal(measurements[0].regions.length,1);
  assert.equal(await dialog.locator('.mk-chip').count(),1);
  assert.match(await dialog.locator('.mk-chip').textContent(),/共用 UV.*2 个岛/);
  assert.match(await dialog.locator('footer output').textContent(),/重叠处会同时着色/);
  if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-mark-shared.png'});
  await submit.click();await dialog.waitFor({state:'detached'});
  const added=(await read()).paint.layers.filter(layer=>!paint.layers.some(l=>l.id===layer.id));
  assert.equal(added.length,1);
  assert.deepEqual(added[0].maskStrokes[0].marking.region,measurements[0].regions[0]);
  await a.key('Control+z');
  await until(async()=> (await read()).revision===revision+5,'撤销共用图形');
  assert.deepEqual((await read()).paint.layers,paint.layers);
  assert.deepEqual(await current(),stacked);
  console.log('PASS M-01 identical stacked UV bounds create one shared paint mask and undo together');
});
