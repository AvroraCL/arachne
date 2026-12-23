// Optional self-contained teaching example. No production app changes.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {reconcile} from './receipt-adapter.mjs';
const root=import.meta.dirname;
const evidence=path.resolve(process.argv[2]??path.join(root,'evidence'));
const output=path.resolve(process.argv[3]??path.join(root,'lesson.html'));
const trace=JSON.parse(await fs.readFile(path.join(root,'trace.json'),'utf8'));
const report=JSON.parse(await fs.readFile(path.join(evidence,'report.json'),'utf8'));
const proof=reconcile(trace,report);
if(!proof.verified)throw Error('Native evidence mismatch: '+proof.reason);
async function hash(name,expected){
  const got=createHash('sha256').update(await fs.readFile(path.join(evidence,name))).digest('hex');
  if(got!==expected)throw Error('Different GLB: '+name);
}
await hash('00-cube.glb',proof.receipts[0].beforeSha);
for(const r of proof.receipts){
  if(!/^[0-9]{2}-[a-z]+$/.test(r.label))throw Error('Invalid receipt label');
  await hash(r.label+'-after.glb',r.afterSha);
}
await hash('07-reopened.glb',proof.receipts.at(-1).afterSha);
trace.receipts=await Promise.all(proof.receipts.map(async r=>{
  const webp=path.join(evidence,r.label+'-input.webp'),png=path.join(evidence,r.label+'-input.png');
  const image=await fs.readFile(webp).then(b=>({b,type:'webp'}),e=>{
    if(e.code!=='ENOENT')throw e;return fs.readFile(png).then(b=>({b,type:'png'}));
  });
  return {...r,image:'data:image/'+image.type+';base64,'+image.b.toString('base64')};
}));
const template=await fs.readFile(path.join(root,'index.html'),'utf8'),player=await fs.readFile(path.join(root,'player.mjs'),'utf8');
const json=JSON.stringify(trace).replaceAll('<','\\u003c');
const html=template.replace('<script type="module" src="player.mjs"></script>',()=>'<script type="application/json" id="source-trace">'+json+'</script><script type="module">'+player+'</script>');
await fs.writeFile(output,html,{flag:'wx'});
console.log('Built',output,proof.receipts.length,'verified native receipts');
