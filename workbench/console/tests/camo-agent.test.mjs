import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {command,inputSchema,validateInput,snapshot,plan,run} from '../../../examples/camo-translator/plugin/agent.mjs';

const input={project:'paint',if_revision:5,camo_project:'Swatches',materials:['Swatch']};
const full=['color','metallic','roughness','normal'];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function document(){
  return {id:'paint',revision:5,source:{material:'Swatch'},paint:{assets:{},textureLayout:{
    Swatch:{size:512,tiles:[{number:1001,color:'#123456'},{number:1002,color:'#654321'}]}
  }}};
}
function source(){
  return {report_sha256:'a'.repeat(64),project_sha256:'b'.repeat(64),report:{
    vehicle:'demo',scale:130,slots:[
      {name:'Skip',tiles:[1001],game_texture:'other_c'},
      {name:'Swatch',tiles:[1001,1002],game_texture:'paint_c'}
    ]
  }};
}

test('Camo command accepts only typed, closed arguments and single component names',()=>{
  assert.equal(command,'camo.export');
  assert.equal(inputSchema.additionalProperties,false);
  assert.deepEqual(validateInput(input),{...input,channels:['color'],normal:'keep',size:4096,
    camo_size:null,remove_vehicle_decals:false,color_adjustment:null,allow_shared_layers:false});
  for(const bad of [null,[],{script:'run'}, {output:'C:\\out'}, {settings:'C:\\test'},
    {project:'../x'},{if_revision:'5'},{if_revision:-1},{if_revision:2**54},
    ...['a/b','c:\\fake','..','-debug','  a','b.','nul','COM1.txt'].map(camo_project=>({camo_project})),
    {materials:[]},{materials:['x','x']},{materials:['a\\b']},{channels:['color','roughness']},
    {normal:'auto'},{size:333},{camo_size:'4096'},{legacy_scale:101},{legacy_scale:null},
    {color_adjustment:'foo'},{remove_vehicle_decals:'false'},{allow_shared_layers:1}]){
    assert.throws(()=>validateInput(bad==null||Array.isArray(bad)?bad:{...input,...bad}),{code:'invalid_input'});
  }
});

test('Camo snapshot binds report, channels, options and exact slot / UDIM choices',()=>{
  const doc=document(),src=source();
  const {summary,binding}=snapshot(input,doc,src);
  assert.deepEqual(summary.skipped,['Skip']);
  assert.deepEqual(summary.rows,[{index:1,slot:'Swatch',source:'Swatch',size:512,tiles:[1001,1002]}]);
  assert.equal(summary.png_count,2);
  assert.equal(summary.estimated_skin_count,3);
  assert.equal(summary.estimated_file_count,6);
  assert.equal(summary.output.receipt,'receipt.json');
  assert.equal(summary.scale,130);
  assert.deepEqual(summary.shared,[]);
  assert.equal(binding.report_sha256,src.report_sha256);
  assert.match(binding.snapshot_sha256,/^[a-f0-9]{64}$/);
  assert.notDeepEqual(snapshot({...input,size:512},doc,src).binding,binding);
  doc.paint.textureLayout.Swatch.tiles[0].color='#111111';
  assert.notDeepEqual(snapshot(input,doc,src).binding,binding);
  assert.throws(()=>snapshot({...input,if_revision:4},doc,src),{code:'revision_mismatch',expected:4,actual:5});
  assert.throws(()=>snapshot({...input,legacy_scale:100},doc,src),{code:'unexpected_legacy_scale'});
  src.report.scale=null;
  assert.throws(()=>snapshot(input,doc,src),{code:'missing_legacy_scale',field:'legacy_scale'});
  assert.equal(snapshot({...input,legacy_scale:100},doc,src).summary.scale,100);
});

test('Camo never silently substitutes shared layers for a missing or damaged tile',()=>{
  const doc=document(),src=source(),tiles=doc.paint.textureLayout.Swatch.tiles;
  const request={...input,channels:full};
  assert.throws(()=>snapshot(request,doc,src),{code:'shared_layers_required',message:/6.*1001.*metallic/});
  assert.equal(snapshot({...request,allow_shared_layers:true},doc,src).summary.shared.length,6);
  tiles[0]={number:1001,asset:'a'.repeat(64)};
  assert.throws(()=>snapshot({...input,allow_shared_layers:true},doc,src),{code:'missing_texture'});
  doc.paint.assets[tiles[0].asset]={width:512,height:256,sha256:tiles[0].asset};
  assert.throws(()=>snapshot(input,doc,src),{code:'texture_size_mismatch'});
  tiles[0]={number:1003,color:'#ffffff'};
  assert.throws(()=>snapshot(input,doc,src),/1003/);
  assert.throws(()=>snapshot({...input,materials:['Absent']},doc,src),/Absent/);
  src.report.slots[0].game_texture='paint_c';
  assert.throws(()=>snapshot(input,document(),src),/Skip/);
});

// Optional local integration. The bundled example builds a tiny synthetic model without the game.
const python=process.env.ARACHNE_CAMO_PYTHON,cli=process.env.ARACHNE_CAMO_CLI;
test('Camo adapter checks actual bytes and stale plans, composes a shared tile and publishes only inside output',
  {skip:!python||!cli},async t=>{
    const root=await mkdtemp(join(tmpdir(),'camo-agent-test-'));
    t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
    const example=fileURLToPath(new URL('../../../examples/camo-translator/example.py',import.meta.url));
    function py(...args){return execFileSync(python,['-B','-X','utf8',...args],{windowsHide:true});}
    py(example,root);
    const cfg=join(root,'demo.json');
    await writeFile(cfg,JSON.stringify({workspace:root,cli}));
    const before=process.env.ARACHNE_CAMO_SETTINGS;
    t.after(()=>{if(before===undefined)delete process.env.ARACHNE_CAMO_SETTINGS;else process.env.ARACHNE_CAMO_SETTINGS=before;});
    process.env.ARACHNE_CAMO_SETTINGS=cfg;
    const raw=py('-c','import sys,zipfile;sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read("s0/color.1001.png"))',join(root,'inbox','swatches.zip'));
    const id=sha(raw),doc=document(),output=join(root,'result');
    await mkdir(output);
    doc.paint.assets[id]={id,sha256:id,width:512,height:512};
    doc.paint.textureLayout.Swatch.tiles=[{number:1001,asset:id},{number:1002,maps:{metallic:{color:'#424242'}}}];
    let revision=5,asset=raw,frames=0;
    const server=createServer(async(req,res)=>{
      const route=req.method+' '+req.url;
      if(route==='GET /api/projects/paint?fields=revision')return res.end(JSON.stringify({revision}));
      if(route==='GET /api/projects/paint/paint/assets/'+id)return res.end(asset);
      if(route==='POST /api/projects/paint/paint/live'){
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const body=JSON.parse(Buffer.concat(chunks));
        if(body.revision===5&&body.tileBase&&body.format==='pbr8'&&body.resolution===512){
          frames++;
          return res.end(Buffer.alloc(512*512*15,Buffer.from([12,34,56,88,99,0,128,64,237,0,0,0,0,255,0])));
        }
      }
      res.writeHead(403);res.end();
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const origin='http://127.0.0.1:'+server.address().port;
    const ctx={origin,doc,input:{...input,channels:full,normal:'flip-green',size:512,allow_shared_layers:true}};
    const {binding}=await plan(ctx);
    assert.equal(frames,0);
    await assert.rejects(run({...ctx,output,binding:{...binding,report_sha256:'0'.repeat(64)}}),{code:'plan_changed'});
    for(const name of ['prepare-report.json','project.json']){
      const path=join(root,'projects','Swatches',name);
      const bytes=await readFile(path);
      await writeFile(path,Buffer.concat([bytes,Buffer.from(' ')]));
      await assert.rejects(run({...ctx,output,binding}),{code:'plan_changed'});
      await writeFile(path,bytes);
    }
    revision++;
    await assert.rejects(run({...ctx,output,binding}),{code:'revision_mismatch'});
    revision--;
    asset=Buffer.from('damaged');
    await assert.rejects(run({...ctx,output,binding}),{code:'texture_hash_mismatch'});
    assert.deepEqual(await readdir(output),[]);
    asset=raw;
    const single={...ctx,input:{...input,size:512},doc:document()};
    const simplePlan=await plan(single);
    const controller=new AbortController();
    await assert.rejects(run({...single,binding:simplePlan.binding,signal:controller.signal,output,
      onProgress:event=>{if(event.phase==='export')controller.abort();}}),{name:'AbortError'});
    assert.deepEqual(await readdir(output),[]);
    await assert.rejects(run({...single,binding:simplePlan.binding,output,
      onProgress:event=>{if(event.phase==='verify')revision++;}}),{code:'revision_mismatch'});
    assert.deepEqual(await readdir(output),[]);
    revision--;
    const colors=join(root,'color-only');
    await mkdir(colors);
    const basic=await run({...single,binding:simplePlan.binding,output:colors});
    assert.equal(basic.skin_count,simplePlan.summary.estimated_skin_count);
    assert.equal(basic.files.length,simplePlan.summary.estimated_file_count);
    assert.equal(basic.png_count,2);
    const progress=[];
    const result=await run({...ctx,output,binding,onProgress:event=>progress.push(event.phase)});
    assert.equal(frames,1);
    assert.equal(result.png_count,8);
    assert.ok(result.files.includes('skin/export-report.json'));
    assert.ok(result.files.includes('receipt.json'));
    assert.ok(result.files.every(f=>!f.includes('..')&&!f.includes(':')&&!f.startsWith('/')));
    assert.deepEqual((await readdir(output)).sort(),['png','receipt.json','skin']);
    assert.deepEqual(await readdir(join(root,'out')),[]);
    assert.deepEqual(await readdir(join(root,'inbox')),['swatches.zip']);
    assert.deepEqual(await readFile(join(output,'png','Painter_Swatch_BaseColor.1001.png')),raw);
    const pixel=name=>JSON.parse(py('-c','from PIL import Image;import json,sys;print(json.dumps(Image.open(sys.argv[1]).convert("RGB").getpixel((5,5))))',
      join(output,'png','Painter_Swatch_'+name+'.png')).toString());
    assert.deepEqual(pixel('BaseColor.1002'),[12,34,56]);
    assert.deepEqual(pixel('Metallic.1002'),[66,66,66]);
    assert.deepEqual(pixel('Normal.1002'),[128,191,237]);
    const receipt=JSON.parse(await readFile(join(output,'receipt.json')));
    assert.equal(receipt.check_id,result.check_id);
    assert.equal(receipt.shared.length,6);
    assert.equal(receipt.shared_color.length,1);
    assert.equal(receipt.source_png_sha256['Painter_Swatch_BaseColor.1001.png'],id);
    assert.ok(progress.length>0);
  });
