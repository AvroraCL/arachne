// node tests/workspace-appearance-integration.mjs --drawing-cli-m01
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import sharp from 'sharp';

export async function checkDrawingCli({api,id,evidence,data}){
  const route='/api/projects/'+id,initial=await api(route);
  const cli=(...args)=>JSON.parse(execFileSync(path.resolve(import.meta.dirname,'..',process.platform==='win32'?'arachne.exe':'arachne'),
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
  console.log('PASS M-01 CLI exported SVG reopened as editable contours and inserted into an existing board');
  console.log('PASS M-01 CLI path, boolean, anchor, copy, place, comp, SVG and snapshot PNG/ZIP, stale revision');
}
