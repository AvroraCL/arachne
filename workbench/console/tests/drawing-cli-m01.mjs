// node tests/workspace-appearance-integration.mjs --drawing-cli-m01
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import sharp from 'sharp';

export async function checkDrawingCli({api,id,evidence,data}){
  const binary=process.env.ARACHNE_CLI||path.resolve(import.meta.dirname,'..',process.platform==='win32'?'arachne.exe':'arachne');
  const route='/api/projects/'+id,initial=await api(route);
  const cli=(...args)=>JSON.parse(execFileSync(binary,
    ['image',...args,'--project',id,'--data-dir',data,'--json'],{encoding:'utf8',stdio:'pipe'}));
  const op=(action,params)=>({op:'image',documentId:'badge',action,...params});
  const shape=(layerId,size)=>op('addLayer',{kind:'shape',layerId,patch:{name:layerId,scale:size/4096,
    shape:{kind:'rectangle',width:size,height:size,fill:'#ffaa00',stroke:null,strokeWidth:0,cornerRadius:0}}});
  const doc=await api(route+'/paint/commands',{revision:initial.revision,operations:[
    op('create',{patch:{name:'标记',width:512,height:512}}),shape('plate',350),shape('hole',150),
    op('create',{documentId:'copy',patch:{name:'标记',width:512,height:512}}),
    op('addLayer',{documentId:'copy',kind:'pixel',layerId:'blank'})
  ]});
  const index=cli('layers');
  assert.equal(index.revision,doc.revision);
  let revision=doc.revision;
  const run=(...args)=>{
    const result=cli(...args,'--document','badge','--if-revision',String(revision));
    assert.equal(result.revision,revision+1);
    revision=result.revision;
    return result;
  };
  run('comp','--name','原稿','--action','save');
  const {ids:[layer]}=run('boolean','--layer','plate,hole','--rule','difference');
  const read=()=>cli('path','--document','badge','--layer',layer).contours;
  const paths=read();
  assert.equal(paths.length,2);
  const point=paths[1].anchors[0].point;
  const moved=[point[0]+.001,point[1]-.001];
  run('anchor','--layer',layer,'--contour','1','--index','0','--edit','move','--point',...moved.map(String));
  assert.ok(read()[1].anchors[0].point.every((v,i)=>Math.abs(v-moved[i])<1e-6));
  const copy=run('copy-to','--layer',layer,'--target','copy');
  const placed=run('place','--target','copy');
  const summary=cli('layers').documents;
  assert.ok(summary.find(d=>d.id==='copy').layers.some(l=>l.id===copy.ids[0]&&l.kind==='shape'));
  assert.ok(summary.find(d=>d.id==='copy').layers.some(l=>l.id===placed.layer));
  assert.equal(summary.find(d=>d.id==='badge').comps[0].status,'已修改');
  const file=ext=>path.join(evidence,'drawing-cli.'+ext);
  const output=ext=>['--output',file(ext),'--replace','--if-revision',String(revision)];
  cli('svg','--document','badge','--layer',layer,...output('svg'));
  assert.match(await fs.readFile(file('svg'),'utf8'),/<path [^>]*M[^>]*M/);
  cli('export','--document','badge','--comp','原稿',...output('png'));
  const batch=cli('export-batch','--document','badge,copy','--comps',...output('zip'));
  assert.equal(batch.files,3);
  const entries=Object.values(unzipSync(await fs.readFile(file('zip'))));
  assert.equal(entries.length,3);
  assert.deepEqual(Buffer.from(entries[1]),await fs.readFile(file('png')));
  const center=async bytes=>(await sharp(bytes).extract({left:256,top:256,width:1,height:1}).ensureAlpha().raw().toBuffer())[3];
  assert.equal(await center(entries[0]),0);
  assert.equal(await center(entries[1]),255);
  assert.throws(()=>cli('export-batch','--if-revision',String(doc.revision),'--output',file('stale.zip'),'--replace'));
  await assert.rejects(fs.access(file('stale.zip')));
  assert.equal((await api(route)).revision,revision);
  const imported=cli('import-svg','--from',file('svg'),'--if-revision',String(revision));
  assert.equal(imported.revision,revision+1);
  assert.equal(cli('path','--document',imported.documentId,'--layer',imported.layerId).contours.length,2);
  const inserted=cli('import-svg','--from',file('svg'),'--document','badge','--if-revision',String(imported.revision));
  assert.equal(inserted.documentId,'badge');
  assert.equal(cli('path','--document','badge','--layer',inserted.layerId).contours.length,2);
  const help=execFileSync(binary,['image','--help'],{encoding:'utf8'});
  assert.match(help,/import-layered/);
  assert.match(help,/export-layered/);
  const pixels=name=>sharp(name).ensureAlpha().raw().toBuffer();
  cli('export','--document','badge','--output',file('source.png'),'--replace');
  const original=await pixels(file('source.png'));
  let current=inserted.revision;
  for(const format of ['ora','psd']){
    const name=path.join(evidence,'中文画板 + #1.'+format.toUpperCase());
    const target=['--document','badge','--output',name];
    const old=String(current-1);
    const result=cli(format==='ora'?'export-layered':'export',...target,'--replace');
    const bytes=await fs.readFile(name);
    assert.equal(result.revision,current);
    assert.equal(result.format,format);
    assert.equal(result.bytes,bytes.length);
    assert.equal(bytes.toString('ascii',0,4),format==='ora'?'PK\x03\x04':'8BPS');
    assert.throws(()=>cli('export-layered',...target),/文件已存在/);
    assert.throws(()=>cli('export-layered',...target,'--if-revision',old,'--replace'));
    assert.throws(()=>cli('export',...target,'--comp','原稿','--replace'),/PNG/);
    assert.ok((await fs.readFile(name)).equals(bytes));
    assert.throws(()=>cli('import-layered','--from',name,'--if-revision',old));
    const truncated=file('truncated.'+format);
    await fs.writeFile(truncated,bytes.subarray(0,6));
    assert.throws(()=>cli('import-layered','--from',truncated,'--if-revision',String(current)));
    assert.equal((await api(route)).revision,current);
    const copy=cli('import-layered','--from',name,'--if-revision',String(current));
    assert.equal(copy.revision,++current);
    assert.ok(copy.documentId&&copy.layerId);
    assert.equal(copy.format,format);
    const board=cli('layers').documents.find(d=>d.id===copy.documentId);
    assert.deepEqual([board.width,board.height],[512,512]);
    assert.ok(board.name.startsWith('中文画板 + #1'));
    assert.ok(board.layers.some(item=>item.id===copy.layerId));
    const kept=cli('export-layered','--document',copy.documentId,'--keep-placed','--output',file('placed.'+format),'--replace');
    assert.ok(kept.keptPlaced>=1);
    const reopened=file(format+'.png');
    cli('export','--document',copy.documentId,'--output',reopened,'--replace');
    assert.equal(await center(await fs.readFile(reopened)),0);
    const sample=await sharp(reopened).extract({left:145,top:256,width:1,height:1}).ensureAlpha().raw().toBuffer();
    assert.equal(sample[3],255);
    // Rounding each layer to 8-bit before blending changes edge coverage by at most one step.
    const composite=await pixels(reopened);
    assert.equal(composite.length,original.length);
    const mismatch=composite.findIndex((value,i)=>Math.abs(value-original[i])>(i%4===3?1:0));
    assert.equal(mismatch,-1,format+' changed a color or coverage beyond one alpha step');
    const flat=cli('import-layered','--from',name,'--composite','--if-revision',String(current));
    assert.equal(flat.revision,++current);
    assert.equal(flat.composite,true);
    const merged=cli('layers').documents.find(d=>d.id===flat.documentId);
    assert.equal(merged.layers.length,1);
    assert.match(merged.name,/合成副本/);
    const exported=file('embedded-'+format+'.png');
    cli('export','--document',flat.documentId,'--output',exported,'--replace');
    const rgb=await pixels(exported);
    assert.equal(rgb.length,original.length);
    // PSD stores 8-bit RGB over white. Compare 8-bit contributions, not the
    // unassociated colors, which are undefined for a transparent pixel.
    const coverage=(value,alpha)=>Math.round(value*alpha/255);
    let different=0;
    for(let i=0;i<rgb.length;i+=4){
      if(rgb[i+3]!==original[i+3])assert.fail(format+' embedded alpha at '+(i/4));
      let delta=0;
      for(let c=0;c<3;c++)delta=Math.max(delta,Math.abs(coverage(rgb[i+c],rgb[i+3])-coverage(original[i+c],original[i+3])));
      if(delta>(format==='ora'||rgb[i+3]===255?0:1))assert.fail(format+' embedded RGB at '+(i/4));
      if(delta)different++;
    }
    console.log('PASS',format,'composite alpha and opaque colors exact, one-step translucent edge pixels',different);
  }
  const profile=cli('export-layered','--document','badge','--output',file('profile.psd'),'--color-space','document','--replace');
  assert.equal(profile.colorSpace,'srgb');
  assert.equal(profile.keptPlaced,0);
  const safe=await fs.readFile(file('profile.psd'));
  assert.throws(()=>cli('export-layered','--document','badge','--output',file('profile.psd'),'--keep-placed','--replace'),/原尺寸/);
  assert.ok(safe.equals(await fs.readFile(file('profile.psd'))));
  assert.throws(()=>cli('export-layered','--document','badge','--output',file('invalid.jpg')),/psd/);
  assert.throws(()=>cli('import-layered','--from',file('png'),'--if-revision',String(current)),/psd/);
  assert.equal((await api(route)).revision,current);
  const maskArgs=['export','--document','badge','--mask-layer',layer,'--output',file('mask.png'),'--replace'];
  assert.throws(()=>cli(...maskArgs),/蒙版/);
  const masked=await api(route+'/paint/commands',{revision:current,operations:[
    op('createMask',{layerId:layer,reveal:false}),
    op('updateLayer',{layerId:layer,patch:{maskEnabled:false,maskDensity:.5,visible:false}})
  ]});
  const receipt=cli(...maskArgs,'--if-revision',String(masked.revision));
  assert.equal(receipt.action,'image.export-mask');
  assert.equal(receipt.layer,layer);
  const gray=sharp(file('mask.png'));
  assert.equal((await gray.metadata()).channels,1);
  const samples=await gray.extractChannel(0).raw().toBuffer();
  assert.equal(samples.length,512*512);
  assert.ok(samples.every(p=>p===128),'disabled hidden mask retains its effective density');
  assert.throws(()=>cli(...maskArgs,'--if-revision',String(current)));
  assert.throws(()=>cli(...maskArgs,'--comp','原稿'));
  assert.throws(()=>cli('export','--document','badge','--mask-layer',layer,'--output',file('bad.ora')),/png/i);
  assert.equal((await api(route)).revision,masked.revision);
  console.log('PASS M-01 CLI grayscale mask export for hidden layer and disabled mask, density and guards');
  console.log('PASS M-01 CLI PSD/ORA round trips, Unicode paths, stale revision and no-overwrite');
  console.log('PASS M-01 CLI exported SVG reopened as editable contours and inserted into an existing board');
  console.log('PASS M-01 CLI path, boolean, anchor, copy, place, comp, SVG and snapshot PNG/ZIP, stale revision');
}
