import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {paintChannels} from '../public/paint-channels.mjs';
import {registerHooks} from 'node:module';
import {pack,plan,readReport} from '../../../examples/camo-translator/plugin/main.mjs';
import {textureContext} from '../public/texture-plugins.mjs';

// The browser resolves these imports through the workbench import map.
const codec='three/addons/libs/fflate.module.js',codecUrl=import.meta.resolve(codec);
const hook=registerHooks({resolve(id,context,next){
  return id===codec?{url:codecUrl,shortCircuit:true}:next(id,context);
}});
test.after(()=>hook.deregister());

const report={vehicle:'swatch_demo',slots:[{name:'Swatch',game_texture:'swatch_c',tiles:[1001,1002]}]};
const fixture=()=>{
  const tiles=[1001,1002].map(number=>({number,asset:'color.'+number,maps:Object.fromEntries(
    ['metallic','normal','roughness'].map(ch=>[ch,{asset:ch+'.'+number}]))}));
  const assets=Object.fromEntries(tiles.flatMap(t=>[t.asset,...Object.values(t.maps).map(m=>m.asset)])
    .map(id=>[id,{width:512,height:512}]));
  return {id:'mock-swatches',revision:7,source:{material:'Swatch'},
    paint:{textureSets:{},textureLayout:{Swatch:{size:512,tiles}},assets}};
};
const inputs={report,hash:'test'};
const context=(doc,read=()=>doc)=>textureContext({read,slot:'Swatch',signal:new AbortController().signal});
test('texture plugins see only copied metadata and declared export operations',async()=>{
  const doc=fixture(),host=context(doc);
  assert.equal(host.paint,undefined);
  assert.equal(host.read,undefined);
  host.layout('Swatch').tiles[0].channels.pop();
  assert.ok(host.layout('Swatch').tiles[0].channels.includes('normal'));
  assert.throws(()=>host.layout('Unknown'),/未知/);
  await assert.rejects(host.png('Swatch',2000,'normal'),/无效/);
  await assert.rejects(host.png('Swatch',1001,'unknown'),/无效/);
  doc.revision++;
  assert.throws(host.current,/修订/);
});
test('texture plugins use the current workbench channels, including non-Camo maps',()=>{
  const doc=fixture(),tile=doc.paint.textureLayout.Swatch.tiles[0];
  for(const key of paintChannels)if(key!=='color')tile.maps[key]={color:'#808080'};
  tile.maps.unknown={color:'#808080'};
  assert.deepEqual(context(doc).layout('Swatch').tiles[0].channels,paintChannels);
});
test('Camo checks the input report and names shared tiles',async()=>{
  const raw=JSON.stringify(report);
  const input=await readReport(new Blob([raw]));
  assert.equal(input.hash,createHash('sha256').update(raw).digest('hex'));
  const doc=fixture();
  assert.deepEqual(plan(context(doc),input,['Swatch'],false).channels,['color']);
  delete doc.paint.textureLayout.Swatch.tiles[1].asset;
  assert.deepEqual(plan(context(doc),input,['Swatch'],false).shared,['Swatch 1002']);
  doc.paint.textureLayout.Swatch.tiles.push({number:1003});
  assert.throws(()=>plan(context(doc),input,['Swatch'],false),/报告之外/);
  await assert.rejects(readReport(new Blob(['{}'])),/准备报告/);
});
test('Camo keeps both UDIMs and all four maps in one revision',async t=>{
  const doc=fixture();
  const host=context(doc),job=plan(host,inputs,['Swatch'],true);
  const exports=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(url.endsWith('fields=revision'))return Response.json({revision:7});
    if(url==='/api/projects/'+doc.id+'/paint/texture-export'){
      assert.equal(options.method,'POST');
      const {revision,channel,tile,textureSet}=JSON.parse(options.body);
      assert.equal(revision,doc.revision);
      assert.equal(textureSet,undefined);
      exports.push(channel+'.'+tile);
      return new Response(doc.paint.textureLayout.Swatch.tiles.find(t=>t.number===tile).maps[channel].asset);
    }
    return new Response(url.split('/').at(-1));
  });
  const data=await pack(host,job,new AbortController().signal,()=>{});
  const entries=unzipSync(new Uint8Array(await data.arrayBuffer()));
  assert.equal(Object.keys(entries).length,9);
  assert.deepEqual(exports.sort(),['metallic.1001','metallic.1002','roughness.1001','roughness.1002']);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(entries['manifest.json'])),job);
  for(const ch of job.channels)for(const n of [1001,1002]){
    assert.equal(new TextDecoder().decode(entries['s0/'+ch+'.'+n+'.png']),ch+'.'+n);
  }
});
test('Camo refuses local and server revision drift and honors cancellation',async t=>{
  const doc=fixture(),job=plan(context(doc),inputs,['Swatch'],false);
  const run=(read,signal=new AbortController().signal)=>pack(context(doc,read),job,signal,()=>{});
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('fields=revision')?
    Response.json({revision:8}):new Response('test'));
  await assert.rejects(run(()=>({...doc,revision:8})),/修订/);
  await assert.rejects(run(()=>doc),/修订/);
  await assert.rejects(run(()=>doc,AbortSignal.abort()),{name:'AbortError'});
});

// The Windows desktop job already provides Chromium, the paint kernel and Pillow.
// Run the same fixture locally with ARACHNE_CAMO_SMOKE=1.
if(process.env.ARACHNE_CAMO_SMOKE==='1'||
   (process.env.GITHUB_ACTIONS==='true'&&process.env.GITHUB_WORKFLOW==='Windows desktop')){
  test('Camo panel exports a ZIP that the Python adapter can read',{timeout:90000},async t=>{
    const {chromium}=await import('playwright-core');
    const {readFile,mkdtemp,rm}=await import('node:fs/promises');
    const {execFileSync}=await import('node:child_process');
    const {fileURLToPath}=await import('node:url');
    const {join}=await import('node:path');
    const {tmpdir}=await import('node:os');
    const example=fileURLToPath(new URL('../../../examples/camo-translator/',import.meta.url));
    const tmp=await mkdtemp(join(tmpdir(),'camo-'));
    t.after(()=>rm(tmp,{recursive:true,force:true,maxRetries:3}));
    const python=(...args)=>execFileSync(process.env.PYTHON||'python',['-X','utf8',...args],
      {cwd:example,encoding:'utf8',timeout:15000,windowsHide:true});
    python('example.py',tmp);
    const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER});
    t.after(()=>browser.close());
    const page=await browser.newPage();
    page.setDefaultTimeout(15000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    // Standalone panel, same module graph as the shipping workbench.
    // Keep the local routes narrow and let the real import map resolve bare dependencies.
    const shell=await readFile(new URL('../public/paint.html',import.meta.url),'utf8');
    const importMap=shell.match(/<script type="importmap">[\s\S]*?<\/script>/)?.[0];
    assert.ok(importMap,'Missing workbench import map');
    let revision=8;
    const html=`<!doctype html><meta charset="utf-8">
      ${importMap}
      <div id="panel"></div><script type="module">
      import {texturePanel} from './texture-panel.mjs';
      import {connectExtensions} from './extension-center.mjs';
      // Standalone texture panels must work without any workbench menu controls.
      await connectExtensions({changed(){},report:e=>{throw Error(e);}});
      const tiles=[1001,1002].map((number,i)=>({number,color:i?'#0d9488':'#ef4444',
        maps:{metallic:{color:'#141414'},roughness:{color:'#727272'},normal:{color:'#8040ed'}}}));
      const doc={id:'demo',revision:7,source:{material:'Swatch',format:'glb'},
        paint:{textureSets:{},textureLayout:{Swatch:{size:512,tiles}}}};
      texturePanel(document.querySelector('#panel'),{document:doc},{busy:()=>false}).sync('Swatch');
      </script>`;
    await page.route('**/*',async route=>{
      const {pathname}=new URL(route.request().url());
      if(pathname==='/')return route.fulfill({contentType:'text/html',body:html});
      if(pathname==='/api/extensions')return route.fulfill({json:{plugins:[
        {id:'sample',enabled:true,official:false,manifest:{name:'Example',toolbar:true}}
      ]}});
      if(pathname==='/api/plugins')return route.fulfill({json:{plugins:[
        {id:'camo',name:'Camo Translator',api:1,enabled:true,builtin:true,hash:'test',point:'texture.export'}
      ]}});
      if(pathname==='/api/plugins/camo/entry.mjs')return route.fulfill({
        contentType:'text/javascript',body:await readFile(new URL('../../../examples/camo-translator/plugin/main.mjs',import.meta.url))
      });
      if(pathname==='/api/plugins/camo/list')return route.fulfill({json:{enabled:false}});
      if(pathname==='/api/projects/demo')return route.fulfill({json:{revision}});
      let file;
      if(/^\/[\w-]+\.(mjs|wasm)$/.test(pathname))file='../public'+pathname;
      if(['/vendor/three/build/three.module.js','/vendor/three/build/three.core.js',
          '/vendor/three/examples/jsm/libs/fflate.module.js','/vendor/three-mesh-bvh/build/index.module.js']
          .includes(pathname))file='../node_modules/'+pathname.slice('/vendor/'.length);
      if(!file)return route.abort();
      return route.fulfill({body:await readFile(new URL(file,import.meta.url)),
        contentType:file.endsWith('.wasm')?'application/wasm':'text/javascript'});
    });
    await Promise.race([
      page.waitForEvent('pageerror').then(error=>{throw error;}),
      page.goto('https://camo.test/').then(()=>page.waitForFunction(()=>document.documentElement.dataset.aep==='sample'))
    ]);
    await page.locator('[data-flow="texture.expand"]').click();
    await page.getByRole('button',{name:'Camo Translator',exact:true}).click();
    await page.locator('dialog input[type=file]').setInputFiles(join(tmp,'projects','Swatches','prepare-report.json'));
    await page.locator('dialog [data-full]').check();
    const build=page.locator('dialog [data-build]');
    await build.click();
    await page.locator('dialog [role=status]').filter({hasText:'无法确认'}).waitFor();
    revision=7;
    const [download]=await Promise.all([page.waitForEvent('download'),build.click()]);
    await download.saveAs(join(tmp,'inbox','panel.zip'));
    const action=(name,...args)=>JSON.parse(python('bridge.py','--settings',join(tmp,'demo.json'),
      name,'Swatches','panel.zip',...args));
    const check=action('check');
    assert.equal(check.png_count,8);
    assert.equal(check.revision,7);
    const output=action('png','--check-id',check.check_id);
    const pixels=python('-c',`from PIL import Image
from pathlib import Path
import json,sys
print(json.dumps([Image.open(Path(sys.argv[1])/("Painter_Swatch_"+key+".png")).getpixel((4,4))[:3]
                  for key in ["BaseColor.1001","BaseColor.1002","Normal.1001"]]))`,output.png);
    assert.deepEqual(JSON.parse(pixels),[[239,68,68],[13,148,136],[128,191,237]]);
    assert.deepEqual(errors,[]);
  });
}
