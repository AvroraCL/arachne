import sharp from 'sharp';
// Run after building the native and WASM kernels. Always edit an isolated copy.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {unzipSync} from 'fflate';
import {createTestRun} from './test-run-directory.mjs';

await using store=await createTestRun('addons-m01-');
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_SERVICE_STDIN:'1',
    ARACHNE_DATA_DIR:store.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
});
const stopped=once(server,'close');
async function until(check){
  for(let i=0;i<600;i++){
    const result=await check();if(result)return result;
    await delay(200);
  }
  throw Error('M-01 表面操作超时');
}
const cli=async(...args)=>JSON.parse((await promisify(execFile)(path.resolve(process.platform==='win32'?'arachne.exe':'arachne'),
  ['project',...args,'--data-dir',store.path,'--json'])).stdout);
let browser;
try{
  await until(()=>fetch(base+'/api/health').then(r=>r.ok,()=>false));
  const {project}=await cli('open',path.resolve('../../examples/m01/M-01.arcd'));
  const url=base+'/api/projects/'+project;
  const read=async(id=project)=>(await fetch(base+'/api/projects/'+id)).json();
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1450,height:900}});
  const errors=[];
  page.on('pageerror',e=>{console.error(e);errors.push(e.message);});
  page.on('console',msg=>{if(msg.type()==='error')console.error(msg.text());});
  page.on('download',f=>console.log('download',f.suggestedFilename()));
  page.on('response',r=>{if(r.status()>=400&&r.url().includes('/paint/'))errors.push(r.status()+' '+r.url());});
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  const button=name=>page.getByRole('button',{name,exact:true});
  async function tool(name){
    await button('表面工具').click();
    await page.getByRole('menuitem',{name,exact:true}).click();
  }
  const addon=id=>page.locator('dialog[data-addon="'+id+'"]');
  async function extension(input){
    const response=await fetch(base+'/api/extensions',{method:'POST',headers:{Origin:base,'Content-Type':'application/json','X-Arachne-Panel':'extensions'},body:JSON.stringify(input)});
    if(!response.ok)throw Error(await response.text());
    return response.json();
  }
  async function enable(id){
    assert.equal((await extension({action:'inspect',id})).enabled,false);
    await extension({action:'enable',id});
    const receipt=await extension({action:'run',command:id+'.inspect',project});
    assert.ok(receipt.data.materials.includes('Porcelain'));
  }
  await enable('wt-skin');
  await enable('art-ballot');
  await enable('photo-studio');
  await page.reload();
  await page.locator('[data-area-mode=material]:enabled').click();
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  const snap=async name=>{
    if(process.env.ARACHNE_ADDON_SHOTS)await page.screenshot({path:path.join(process.env.ARACHNE_ADDON_SHOTS,name+'.png')});
  };
  let seamChecks;
  const before=await read();
  await tool('战雷涂装导出');
  const wt=addon('wt-skin');
  const size=process.argv.includes('--4k')?4096:512;
  await wt.getByLabel('输出尺寸').selectOption(String(size));
  await wt.getByLabel('游戏贴图名称').first().fill('m01');
  await snap('wt');
  const pending=page.waitForEvent('download',{timeout:150000});
  await wt.getByText('导出并校验').click();
  const download=await pending;
  const proof=process.env.ARACHNE_ADDON_SHOTS;
  if(proof)await fs.copyFile(await download.path(),path.join(proof,'m01.zip'));
  const files=unzipSync(await fs.readFile(await download.path()));
  assert.deepEqual(Object.keys(files),['m01_c.dds','m01_n.dds','m01.blk']);
  const blk=new TextDecoder().decode(files['m01.blk']);
  for(const name of ['m01_c.dds','m01_n.dds']){
    const header=new DataView(files[name].buffer,files[name].byteOffset);
    assert.equal(header.getUint32(16,true),size);
    assert.equal(header.getUint32(28,true),Math.log2(size)+1);
    assert.ok(blk.includes('"'+name+'"'));
  }
  const res=await fetch(url+'/paint/live',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:before.revision,resolution:size,format:'pbr8'})});
  const p=new Uint8Array(await res.arrayBuffer());
  assert.equal(p.length,size*size*15);
  for(let i=0;i<size*size;i+=271){
    const a=i*15,b=128+i*4;
    assert.deepEqual([...files['m01_c.dds'].subarray(b,b+4)],[p[a+2],p[a+1],p[a],p[a+13]]);
    assert.deepEqual([...files['m01_n.dds'].subarray(b,b+4)],[p[a+3],p[a+6],255-p[a+4],p[a+7]]);
  }
  await wt.getByLabel('DDS 格式').selectOption('DXT5');
  await wt.getByLabel('法线约定').selectOption('战雷原图');
  await wt.getByLabel('颜色 Alpha').selectOption('纯黑');
  await wt.getByText('一图多映射').first().click();
  await wt.getByLabel('额外颜色源名').first().fill('m01_alias');
  // Cold codec loading must not lose the initial message to the new worker.
  if(size===512)await page.route('**/chromove-dds.wasm',async route=>{
    await delay(300);
    await route.continue();
  },{times:1});
  const packedDownload=page.waitForEvent('download',{timeout:150000});
  await wt.getByText('导出并校验').click();
  const packed=unzipSync(await fs.readFile(await (await packedDownload).path()));
  assert.match(new TextDecoder().decode(packed['m01.blk']),/m01_alias\*/);
  for(const key of ['m01_c.dds','m01_n.dds']){
    assert.equal(new TextDecoder().decode(packed[key].subarray(84,88)),'DXT5');
    assert.equal(new DataView(packed[key].buffer,packed[key].byteOffset).getUint32(28,true),Math.log2(size)+1);
  }
  if(size===512){
    await wt.getByText('检查全模型',{exact:true}).click();
    const scan=wt.locator('dialog.wt-inspection');
    await scan.waitFor({timeout:60000});
    assert.equal(await scan.getByText('生成修复层',{exact:true}).isEnabled(),true);
    await snap('inspection');
    const map=scan.locator('canvas');
    const rect=await map.boundingBox();
    await map.hover({position:{x:rect.width*0.88,y:rect.height*0.047}});
    await scan.getByText(/Flank_R，M-01，字形相似度/).waitFor({timeout:4000});
    await scan.getByText(/贴图读数.*M-01 × 3/).waitFor();
    await snap('inspection-reading');
    await scan.getByLabel('材质',{exact:true}).selectOption('Graphite');
    await scan.getByText(/8K 补采 5 段/).waitFor();
    await snap('inspection-graphite');
    await scan.getByLabel('材质',{exact:true}).selectOption('Signal');
    await scan.getByLabel('Signal UV 检查图').waitFor();
    const inspecting=page.waitForEvent('download');
    await scan.getByText('保存检查结果').click();
    const scanFiles=unzipSync(await fs.readFile(await (await inspecting).path()));
    const {inspection}=JSON.parse(new TextDecoder().decode(scanFiles['report.json']));
    assert.equal(inspection.slots.length,8);
    assert.deepEqual(inspection.unavailable,[]);
    const seams=JSON.parse(new TextDecoder().decode(scanFiles['seams.json']));
    assert.ok(inspection.seamEdges>1000&&inspection.sampled/inspection.seamEdges>0.999);
    assert.equal(inspection.notSampled+inspection.sampled+inspection.materialBoundaries,inspection.seamEdges);
    assert.equal(seams.length,inspection.seamEdges);
    assert.equal(seams.filter(s=>s.sampleResolution===4096).length,inspection.fineSampled);
    assert.ok(inspection.fineSampled>700);
    assert.equal(inspection.sparseContrast,7);
    const repairs=inspection.issues.filter(i=>i.repair);
    seamChecks=repairs;
    // The isolated speck on the right flank must not tint its clean neighbours.
    const speck=repairs.find(i=>i.object==='Flank_R'&&i.faces.join('/')==='12376/12501');
    assert.equal(speck?.repair.previewPixels,1);
    assert.equal(speck.repair.pixels.length,4);
    assert.equal(speck.maxDelta4k,77);
    assert.equal(repairs.length,11);
    assert.equal(repairs.filter(r=>r.maxDelta4k===0).length,5);
    for(const issue of repairs){
      assert.equal(issue.repair.side,4096);
      assert.ok(issue.review&&!issue.sparseContrast&&issue.independentPairs>=3);
      assert.equal(issue.triangles.length,2);
      assert.equal(issue.uvFaces.length,2);
      assert.ok(issue.repair.pixels.length>0);
      assert.equal(issue.repair.scale*issue.repair.side,issue.repair.side-1);
    }
    assert.equal(inspection.issues.filter(s=>s.sparseContrast).length,7);
    assert.ok(inspection.filteredRisk>0);
    assert.equal(inspection.sampled8k,5);
    assert.equal(inspection.notSampled,0);
    assert.deepEqual(seams.filter(s=>s.sampleResolution===8192).map(s=>s.independentPairs).sort((a,b)=>a-b),[2,2,2,2,17]);
    assert.ok(seams.every(s=>s.maxDelta!=null||s.skipped));
    for(const {pixelPairs,sampleResolution} of seams.filter(s=>s.pixelPairs)){
      assert.ok([2048,4096,8192].includes(sampleResolution));
      assert.ok(pixelPairs.flat().every(p=>p>=0&&p<sampleResolution**2));
    }
    assert.equal(seams.filter(s=>s.maxDelta!=null).length,inspection.sampled);
    assert.equal(seams.filter(s=>s.pixelPairs?.length>0).length,inspection.supplemental);
    assert.equal(seams.filter(s=>s.independentPairs>0&&s.independentPairs<3).length,inspection.sparse);
    assert.ok(inspection.supplemental>0&&inspection.sparse>0);
    assert.ok(seams.every(s=>s.samplePairs>=3||!s.review));
    assert.ok((await sharp(scanFiles['inspection.png']).metadata()).width>512);
    const porcelain=inspection.slots.find(s=>s.slot==='Porcelain');
    for(const [x,y] of [[593,30],[457,205],[556,283],[246,300],[474,360],[553,436],[45,450],[480,510]]){
      assert.ok(porcelain.labels.some(({bounds:[l,t,r,b]})=>l<x/674&&x/674<r&&t<y/674&&y/674<b));
    }
    assert.equal(inspection.slots.find(s=>s.slot==='Signal').labels.length,5);
    assert.equal(inspection.candidates,14);
    assert.equal(inspection.recognized,14);
    const labels=inspection.slots.flatMap(s=>s.labels);
    assert.ok(labels.every(l=>l.source==='raster'&&l.review&&l.similarity>80));
    assert.deepEqual(labels.map(l=>l.content).sort(),
      ['M-01','M-01','M-01','M-01','01','ARACHNE','RF','LF','RR','LR','RF','LF','RR','LR'].sort());
    for(const code of ['RF','LF','RR','LR']){
      assert.equal(labels.filter(l=>l.content===code&&l.objects.includes(code+'_Guard')).length,2);
    }
    assert.equal(inspection.slots.flatMap(s=>s.labels).filter(l=>l.objects.length>0).length,14);
    const flank=porcelain.labels.filter(l=>l.objects.some(o=>o.startsWith('Flank_')));
    assert.equal(flank.length,2);
    assert.ok(Math.abs(flank[0].boxAspect-flank[1].boxAspect)<0.05);
    await scan.getByLabel('关闭检查').click();
    const saving=page.waitForEvent('download',{timeout:10000});
    await wt.getByText('保存交付预设').click();
    const presetPath=path.join(store.path,'m01.delivery.json');
    await (await saving).saveAs(presetPath);
    const preset=JSON.parse(await fs.readFile(presetPath,'utf8'));
    assert.equal(preset.uvSha256,before.source.uvSha256);
    assert.deepEqual(preset.skin.protections,[]);
    const run=async(...args)=>promisify(execFile)(path.resolve(process.platform==='win32'?'arachne.exe':'arachne'),
      ['deliver',...args,'--project',project,'--data-dir',store.path,'--preset',presetPath,'--json'],
      {env:{...process.env,ARACHNE_BROWSER:path.join(store.path,'no-browser')}});
    const report=JSON.parse((await run('check')).stdout);
    assert.equal(report.passed,true);
    assert.equal(report.skin.archiveVerified,false);
    assert.equal(report.dds,2);
    const choose=page.waitForEvent('filechooser');
    await wt.getByText('按预设交付').click();
    const ready=page.waitForEvent('download',{timeout:120000});
    const response=page.waitForResponse(r=>r.url()===url+'/delivery',{timeout:120000});
    await (await choose).setFiles(presetPath);
    const delivered=await response;
    if(!delivered.ok())throw Error(await delivered.text());
    const bundle=unzipSync(await fs.readFile(await (await ready).path()));
    assert.deepEqual(Object.keys(bundle).sort(),['inspection.png','report.json','skin.zip','views.png']);
    const exported=JSON.parse(new TextDecoder().decode(bundle['report.json']));
    assert.equal(exported.skin.archiveVerified,true);
    const [color,normal]=exported.skin.mipChecks;
    assert.equal(color.bc3Reference,true);
    assert.equal(color.levels.length,Math.log2(size)+1);
    assert.equal(color.levels.at(-1).size,1);
    assert.ok(color.seams>0 && color.levels.some(m=>m.risk>0));
    assert.equal(normal.color,false);
    assert.equal(normal.levels.length,color.levels.length);
    console.log('DDS',color.levels.map(l=>[l.size,l.risk,l.new]));
    assert.deepEqual(exported.inspection,inspection);
    assert.deepEqual(bundle['inspection.png'],scanFiles['inspection.png']);
    assert.equal(exported.revision,before.revision);
    assert.deepEqual(unzipSync(bundle['skin.zip']),packed);
    const metadata=await sharp(bundle['views.png']).metadata();
    assert.deepEqual([metadata.width,metadata.height],[1024,1024]);
    const failed=path.join(store.path,'failed');
    for(const [bad,step] of [[{...preset,uvSha256:'0'.repeat(64)},'uv'],
      [{...preset,skin:{...preset.skin,protections:undefined}},'skin']]){
      await fs.writeFile(presetPath,JSON.stringify(bad));
      await assert.rejects(run('run','--output',failed),e=>e.code===6&&JSON.parse(e.stdout).failedStep===step);
      await assert.rejects(fs.access(failed),{code:'ENOENT'});
    }
    console.log('PASS M-01 preset CLI, panel replay, pixel parity and failed deliveries');
  }
  await wt.getByLabel('关闭').click();
  assert.equal((await read()).revision,before.revision);
  console.log('PASS M-01 DDS, BLK and material channels',size);
  await tool('AI 候选盲选');
  const ab=addon('art-ballot');
  for(const [suffix,background] of [['一','#c45321'],['二','#4074b0']]){
    const buffer=await sharp({create:{width:240,height:180,channels:4,background}}).png().toBuffer();
    await ab.getByLabel('候选图'+suffix).setInputFiles({name:'test'+suffix+'.png',mimeType:'image/png',buffer});
  }
  await ab.getByText('开始盲选').click();
  await ab.getByLabel('选择 B').check();
  assert.ok(!(await ab.textContent()).includes('test一.png'));
  await ab.getByText('记录并揭晓').click();
  await ab.getByText(/逐项评分/).waitFor();
  const scores=ab.locator('select');
  assert.equal(await scores.count(),10);
  for(let i=0;i<10;i++)await scores.nth(i).selectOption(i<5?'3':'4');
  await snap('blind');
  await ab.getByText('记录并揭晓').click();
  const result=await page.evaluate(key=>JSON.parse(localStorage.getItem(key))[0],'arachne.art-ballots.'+project);
  assert.equal(result.selected,'B');
  assert.equal((await read()).revision,before.revision);
  await ab.getByText('将 B 添加为贴花').click();
  await ab.waitFor({state:'detached'});
  const after=await read();
  assert.equal(after.paint.layers.length,before.paint.layers.length+1);
  assert.equal(after.paint.assets[after.paint.layers.at(-1).image].name,result.options[1].source);
  console.log('PASS blind comparison and selection',result.options[1].source);
  await tool('摄影棚与海报');
  const studio=addon('photo-studio');
  const ready=async()=>{
    await studio.locator('fieldset:not([disabled])').waitFor({timeout:120000});
    console.log('studio',await studio.locator('pre').textContent());
    await snap('studio');
    assert.match(await studio.locator('pre').textContent(),/拖动预览/);
  };
  await ready();
  await studio.getByLabel('版式',{exact:true}).selectOption('compare');
  await studio.getByLabel('画幅',{exact:true}).selectOption('tall');
  await page.waitForFunction(()=>{const c=document.querySelector('[data-addon=photo-studio] canvas');return c.height>c.width;});
  await snap('tall');
  await studio.getByLabel('版式',{exact:true}).selectOption('poster');
  await studio.getByLabel('画幅',{exact:true}).selectOption('wide');
  await studio.getByLabel('标题').fill('M-01');
  await studio.getByLabel('说明').fill('逐野号四足科考机器人');
  await studio.getByLabel('水平角').press('ArrowRight');
  const png=page.waitForEvent('download',{timeout:30000});
  await studio.getByText('导出 PNG').click();
  const output=await png;
  const pngFile=await output.path();
  const picture=sharp(pngFile);
  assert.equal((await picture.metadata()).width,1920);
  const crop=await picture.extract({left:920,top:100,width:760,height:740}).png().toBuffer();
  assert.ok((await sharp(crop).stats()).entropy>0.5);
  if(process.env.ARACHNE_ADDON_SHOTS)await fs.copyFile(pngFile,path.join(process.env.ARACHNE_ADDON_SHOTS,'poster.png'));
  await snap('studio');
  await studio.getByText('保存到绘制').click();
  await page.locator('dialog[data-addon=photo-studio] fieldset[disabled]').waitFor({state:'detached',timeout:90000});
  if(await studio.count())throw Error(await studio.locator('pre').textContent());
  const saved=await read();
  const added=Object.keys(saved.paint.imageDocuments).filter(k=>!after.paint.imageDocuments?.[k]);
  assert.equal(added.length,1);
  const document=saved.paint.imageDocuments[added[0]];
  assert.equal(saved.revision,after.revision+1);
  assert.ok(document.layers.some(l=>l.text?.content==='M-01'));
  assert.ok(document.layers.some(l=>l.name.endsWith('阴影')));
  assert.ok(document.layers.some(l=>l.name==='作品主图'));
  const file=path.join(store.path,'studio.arcd');
  await cli('save','--project',project,'--output',file);
  const reopened=await read((await cli('open',file)).project);
  assert.deepEqual(reopened.paint.imageDocuments[added[0]],document);
  await page.locator('[data-area-mode=drawing][aria-pressed=true]').waitFor();
  await page.getByText('作品主图阴影',{exact:true}).first().waitFor();
  await snap('editable');
  console.log('PASS studio, PNG and editable poster reopened',document.layers.length);
  if(proof)await fs.copyFile(file,path.join(proof,'M-01-poster.arcd'));
  const undo=await fetch(url+'/paint/undo',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:saved.revision})});
  if(!undo.ok)throw Error(await undo.text());
  const undone=await read();
  assert.deepEqual(undone.paint.imageDocuments,after.paint.imageDocuments);
  assert.deepEqual(undone.paint.layers,after.paint.layers);
  const stale=await fetch(url+'/paint/photo-poster',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:saved.revision,name:'stale',width:100,height:100,layers:[]})});
  assert.ok(!stale.ok);
  // Optional longer run. Use fresh scans after each click so stale patches
  // cannot mask interference between adjacent repairs.
  if(process.argv.includes('--repair')){
    assert.ok(seamChecks,'Run --repair separately from --4k');
    const copy=(await cli('open',path.resolve('../../examples/m01/M-01.arcd'))).project;
    await page.goto(base+'/paint.html?project='+copy,{waitUntil:'domcontentloaded'});
    await page.locator('[data-area-mode=material]:enabled').click();
    await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
    const scan=wt.locator('dialog.wt-inspection');
    async function inspect(){
      await tool('战雷涂装导出');
      await wt.getByText('检查全模型',{exact:true}).click();
      await scan.waitFor({timeout:60000});
    }
    for(const issue of seamChecks){
      await inspect();
      await scan.getByLabel('材质',{exact:true}).selectOption(issue.slots[0]);
      const list=scan.locator('.wt-issues select');
      const labels=await list.locator('option').allTextContents();
      const index=labels.findIndex(t=>t.includes(issue.faces.join(' / ')));
      assert.ok(index>=0,issue.object);
      await list.selectOption(String(index));
      await scan.getByText('生成修复层',{exact:true}).click();
      await scan.waitFor({state:'detached'});
    }
    await inspect();
    await scan.getByText(/比色覆盖 100%，0 段待复核.*贴图识别 14 \/ 14/).first().waitFor();
    await snap('repaired');
    const {revision}=await read(copy);
    for(const textureSet of new Set(seamChecks.map(r=>r.slots[0]))){
      for(const resolution of [2048,4096]){
        const response=await fetch(base+'/api/projects/'+copy+'/paint/live',{
          method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
          body:JSON.stringify({revision,textureSet,tileBase:true,resolution,format:'legacy'})
        });
        assert.ok(response.ok);
        const pixels=new Uint8Array(await response.arrayBuffer());
        assert.equal(pixels.length,6*resolution*resolution);
        for(const row of seamChecks.filter(r=>r.slots[0]===textureSet)){
          const count=5*row.samplePairs*resolution/2048;
          for(let k=0;k<count;k++){
            const t=(k+.5)/count;
            const [a,b]=row.samples.map(([x,y,u,v])=>6*(Math.floor((x+(u-x)*t)*resolution)
              +resolution*Math.floor((y+(v-y)*t)*resolution)));
            for(let c=0;c<3;c++)assert.equal(pixels[a+c],pixels[b+c],row.object+' '+resolution);
          }
        }
      }
    }
    console.log('PASS M-01 repaired seams at 2K and 4K',seamChecks.length);
  }
  for(const id of ['wt-skin','art-ballot','photo-studio']){
    await extension({action:'disable',id});
    assert.equal((await extension({action:'inspect',id})).enabled,false);
  }
  assert.equal((await read()).revision,undone.revision);
  console.log('PASS poster undo, stale revision rejection and deactivation');
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();server.stdin.end();await stopped;
}
