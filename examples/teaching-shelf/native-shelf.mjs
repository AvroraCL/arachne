import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const ROOT=path.resolve(process.env.ARACHNE_CONSOLE),OUT=path.resolve(process.env.OUT??import.meta.dirname+'/native-run'),bin=path.resolve(process.env.ARACHNE_NATIVE_BIN);
const {chromium}=createRequire(ROOT+'/package.json')('playwright-core');
const {Vector3}=createRequire(ROOT+'/package.json')('three');
const {unpack,rows,worldMatrix}=await import(pathToFileURL(ROOT+'/mesh-glb.mjs'));
await fs.mkdir(OUT,{recursive:true});
const data=await fs.mkdtemp(OUT+'/data-');
const sock=net.createServer().listen(0,'127.0.0.1');await once(sock,'listening');const {port}=sock.address();await new Promise(r=>sock.close(r));const base='http://127.0.0.1:'+port;
let child,browser,page,project,logs='';
const report={baseline:'e13511f5',scope:'native full workbench, trusted keyboard, persisted transaction and GLB geometry',steps:[],errors:[],negatives:[]};
const write=()=>fs.writeFile(OUT+'/report.json',JSON.stringify(report,null,2));
async function wait(fn,ms=30000){let end=Date.now()+ms;while(Date.now()<end){try{let v=await fn();if(v)return v}catch{}await delay(150)}throw Error('timeout');}
async function api(route,body){let r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});if(!r.ok)throw Error(route+' '+r.status+' '+await r.text());return r;}
async function startServer(){child=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:ROOT,env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_PAINT_KERNEL:path.join(bin,'libarachne_paint.so'),ARACHNE_CLI:path.join(bin,'arachne')},stdio:['ignore','pipe','pipe']});for(const s of [child.stdout,child.stderr])s.on('data',d=>logs+=d);await wait(()=>fetch(base+'/api/health').then(r=>r.ok),40000)}
async function restart(){if(child.exitCode===null){child.kill();await Promise.race([once(child,'exit'),delay(2000)])}await startServer();await page.goto(base+'/paint.html?project='+project);await ready().waitFor();await rowsUI().first().waitFor();}
const read=async()=>await(await api('/api/projects/'+project)).json();
const ready=()=>page.locator('.editor-viewport[data-state=ready]').first(),canvas=()=>ready().locator('canvas').first(),rowsUI=()=>page.locator('[data-scene-object-id]');
function summarize(bytes){let file=unpack(bytes),meshes=[];for(let j=0;j<file.doc.nodes.length;j++){const n=file.doc.nodes[j];if(n.mesh==null)continue;const mat=worldMatrix(file.doc,j),v=[];for(const p of file.doc.meshes[n.mesh].primitives)for(const q of rows(file,p.attributes.POSITION,'VEC3'))v.push(new Vector3(...q).applyMatrix4(mat).toArray());let lo=[0,1,2].map(k=>Math.min(...v.map(p=>p[k]))),hi=[0,1,2].map(k=>Math.max(...v.map(p=>p[k])));meshes.push({id:j,name:n.name,center:lo.map((x,k)=>(x+hi[k])/2),size:lo.map((x,k)=>hi[k]-x),vertices:v.length,worldVertexSha:createHash('sha256').update(JSON.stringify(v)).digest('hex')})}return meshes;}
async function snapshot(name){const doc=await read(),bytes=Buffer.from(await(await api('/api/projects/'+project+'/paint/model-glb',{revision:doc.revision})).arrayBuffer());await fs.writeFile(OUT+'/'+name+'.glb',bytes);const item={revision:doc.revision,meshSelection:doc.meshSelection,mesh:summarize(bytes),sha256:createHash('sha256').update(bytes).digest('hex')};await fs.writeFile(OUT+'/'+name+'.json',JSON.stringify(item,null,2));return item}
async function snap(name){await delay(100);await page.screenshot({path:OUT+'/'+name+'.png'});}
const near=(a,b)=>assert.ok(Math.abs(a-b)<2e-6,JSON.stringify({actual:a,expected:b}));
async function checkSelected(index){await rowsUI().nth(index).click();await page.locator('.editor-viewport[data-active-object]:not([data-active-object=""])').first().waitFor();await canvas().focus();let b=await canvas().boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2)}
async function op(label,keys,index,kind){const before=await snapshot(label+'-before'),requests=[],responses=[];await checkSelected(index);const handler=req=>{if(req.method()==='POST'&&/\/paint\/(model|mesh-edit)$/.test(req.url())){const b=req.postDataJSON();if(!b.preview&&!b.history)requests.push({path:new URL(req.url()).pathname,body:b});}};const responseHandler=async res=>{if(res.request().method()==='POST'&&/\/paint\/(model|mesh-edit)$/.test(res.url())){let b=res.request().postDataJSON();if(!b.preview&&!b.history){let d;try{d=await res.json()}catch{}responses.push({status:res.status(),revision:d?.revision??d?.document?.revision,body:d?.meshSelection});}}};
page.on('request',handler);page.on('response',responseHandler);
try{for(let k of keys.slice(0,-1)){await page.keyboard.press(k);await delay(80)}await snap(label+'-input');const input=await page.evaluate(()=>({active:document.activeElement?.tagName,activeRole:document.activeElement?.getAttribute('role'),focusedCanvas:document.activeElement?.matches('canvas'),modalText:[...document.querySelectorAll('[role=status],.editor-viewport [aria-live]')].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.innerText).filter(Boolean).slice(0,12)}));await page.keyboard.press(keys.at(-1));
let next;try{next=await wait(async()=>{let d=await read();return d.revision>before.revision?d:null},12000)}catch{const draft=JSON.parse(await fs.readFile(data+'/projects/'+project+'/project-draft.json','utf8'));if(draft.revision!==before.revision+1)throw Error('operation not persisted');await restart();next=await read()}
assert.equal(next.revision,before.revision+1);await ready().waitFor();if(kind==='duplicate')await page.waitForFunction(n=>document.querySelectorAll('[data-scene-object-id]').length===n,before.mesh.length+1);await snap(label+'-confirmed');const after=await snapshot(label+'-after');assert.equal(after.revision,next.revision);assert.equal(requests.length,1);assert.equal(requests[0].body.revision,before.revision);if(kind==='duplicate'){assert.equal(requests[0].body.operation.type,'duplicateObjects');assert.equal(after.mesh.length,before.mesh.length+1);for(let prev of before.mesh){const current=after.mesh.find(o=>o.id===prev.id);assert.equal(current.worldVertexSha,prev.worldVertexSha)}let src=before.mesh[index],dst=after.mesh.find(o=>!before.mesh.some(p=>p.id===o.id));assert.ok(dst);src.size.forEach((x,k)=>near(dst.size[k],x));near(dst.center[1]-src.center[1],.49);near(dst.center[0],src.center[0]);near(dst.center[2],src.center[2]);}
let receipt={label,kind,keys,request:requests[0],responses,input,before,after};report.steps.push(receipt);await write();console.log(label,before.revision,after.revision,JSON.stringify(after.mesh));return receipt;
}finally{page.off('request',handler);page.off('response',responseHandler)}}
try{await startServer();browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER??'/tmp/chromium',args:['--no-sandbox','--disable-dev-shm-usage','--use-angle=swiftshader','--enable-unsafe-swiftshader']});page=await browser.newPage({viewport:{width:1320,height:850},deviceScaleFactor:1});page.on('pageerror',e=>report.errors.push(e.message));
await page.goto(base);await page.locator('#welcome-none').waitFor();await page.locator('#welcome-card').getByRole('button',{name:'建模',exact:true}).click();await page.waitForURL(url=>url.searchParams.has('project'));project=new URL(page.url()).searchParams.get('project');await ready().waitFor();
await canvas().press('Shift+a');await page.getByRole('menuitem',{name:'网格',exact:true}).click();await page.getByRole('menuitem',{name:'立方体',exact:true}).click();await rowsUI().first().waitFor();await ready().waitFor();
let initial=await snapshot('00-cube');initial.mesh[0].size.forEach(x=>near(x,2));report.initial=initial;
for(const [i,axis,n] of [[1,'x','.38'],[2,'y','.14'],[3,'z','.01']])await op('0'+i+'-scale', ['s',axis,...('0'+n),'Enter'],0,'scale');
await op('04-place',['g','z','0','.','1','1','Enter'],0,'move');
const cancelBefore=await snapshot('cancel-before');await checkSelected(0);await page.keyboard.press('Shift+d');await page.keyboard.press('z');await page.keyboard.press('1');await snap('cancel-preview');await page.keyboard.press('Escape');await delay(400);const cancelAfter=await snapshot('cancel-after');assert.equal(cancelAfter.revision,cancelBefore.revision);assert.equal(cancelAfter.sha256,cancelBefore.sha256);report.negatives.push({name:'cancel duplicate',unchanged:true});
await op('05-copy',['Shift+d','z','0','.','4','9','Enter'],0,'duplicate');await op('06-copy',['Shift+d','z','0','.','4','9','Enter'],1,'duplicate');await page.reload();await ready().waitFor();await rowsUI().first().waitFor();const result=await snapshot('07-reopened');result.mesh.sort((a,b)=>a.center[1]-b.center[1]);assert.equal(result.mesh.length,3);for(let i=0;i<3;i++){[.76,.02,.28].forEach((x,k)=>near(result.mesh[i].size[k],x));near(result.mesh[i].center[1],.11+.49*i);}
report.final=result;report.pass=true;await snap('07-reopened');await write();
}catch(e){report.failure=e.stack;await write();console.error(e);await page?.screenshot({path:OUT+'/error.png'}).catch(()=>{});process.exitCode=1}
finally{await browser?.close();child?.kill();await fs.writeFile(OUT+'/server.log',logs);}
