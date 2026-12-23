import assert from 'node:assert/strict';import path from 'node:path';import fs from 'node:fs/promises';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
const root=path.resolve(process.argv[2]??path.resolve(import.meta.dirname,'../../workbench/console')),require=createRequire(path.join(root,'package.json')),THREE=require('three');
const {createModelTransform,numericModelDelta,worldAxes}=await import(pathToFileURL(path.join(root,'public/paint-model-transform.mjs')));
const initialMatrix=new THREE.Matrix4(),camera=new THREE.OrthographicCamera(-5,5,5,-5,.1,100);camera.position.set(3,4,8);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);
const rect={left:0,top:0,width:960,height:540},pointer={clientX:620,clientY:270};
const ui=v=>[v.x,-v.z,v.y];const glb=v=>new THREE.Vector3(v[0],v[2],-v[1]);
const clean=v=>v.map(x=>Math.abs(x)<1e-10?0:Math.round(x*1e12)/1e12);
function bounds(matrix){const p=[];for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1])p.push(new THREE.Vector3(x,y,z).applyMatrix4(matrix));const b=new THREE.Box3().setFromPoints(p),center=b.getCenter(new THREE.Vector3()),size=b.getSize(new THREE.Vector3());return{center:clean(ui(center)),size:clean([size.x,size.z,size.y])};}
const snap=items=>items.map(({id,matrix})=>({id,...bounds(matrix),matrix:matrix.toArray()}));
let items=[{id:'plate-1',matrix:initialMatrix}],chosen=items[0],steps=[];
const ops=[
 {tool:'scale',axis:'X',value:.38,entry:'0.38',title:'设置宽度',keys:['S','X','0.38','Enter'],target:760},
 {tool:'scale',axis:'Y',value:.14,entry:'0.14',title:'设置深度',keys:['S','Y','0.14','Enter'],target:280},
 {tool:'scale',axis:'Z',value:.01,entry:'0.01',title:'压成隔板',keys:['S','Z','0.01','Enter'],target:20},
 {tool:'translate',axis:'Z',value:.11,entry:'0.11',title:'定位底层隔板',keys:['G','Z','0.11','Enter'],target:110},
 {tool:'translate',axis:'Z',value:.49,entry:'0.49',title:'复制到中层',keys:['Shift+D','Z','0.49','Enter'],duplicate:true,target:600},
 {tool:'translate',axis:'Z',value:.49,entry:'0.49',title:'复制到顶层',keys:['Shift+D','Z','0.49','Enter'],duplicate:true,target:1090}
];
for(const [idx,o] of ops.entries()){
 const before=snap(items),parent=chosen,sourceId=chosen.id;
 const pivot=new THREE.Vector3().setFromMatrixPosition(parent.matrix),session=createModelTransform({tool:o.tool,pivot,orientation:'global',localFrame:worldAxes,camera,rect,pointer});
 const events=[];
 for(const key of [o.axis,...o.entry]){
  const consumed=session.key({key,shiftKey:false});assert(consumed,'native rejected '+key);
  const delta=session.result();events.push({key,consumed,description:session.describe(),delta:delta?.toArray()??null});
 }
 const finalDelta=session.result();assert(finalDelta,'native final state invalid');session.dispose();
 const axis='XYZ'.indexOf(o.axis),value=o.value;
 function pose(t){
  const v=o.tool==='scale'?[1,1,1]:[0,0,0];v[axis]=o.tool==='scale'?1+(value-1)*t:value*t;
  return numericModelDelta(o.tool,v,pivot,worldAxes).multiply(parent.matrix.clone());
 }
 assert.ok(finalDelta.clone().multiply(parent.matrix).elements.every((x,i)=>Math.abs(x-pose(1).elements[i])<1e-8));
 const id=o.duplicate?'plate-'+(items.length+1):parent.id;
 const fixed=o.duplicate?items:items.filter(a=>a.id!==id);
 const frames=[];
 for(let n=0;n<=24;n++){const p=n/24,t=p*p*(3-2*p),matrix=pose(t);frames.push({t:p,eased:t,parts:snap([...fixed,{id,matrix}]),activeId:id,copyPreview:!!o.duplicate&&n<24});}
 chosen={id,matrix:finalDelta.clone().multiply(parent.matrix)};items=[...fixed,chosen];let after=snap(items);
 assert.deepEqual(after.map(({matrix,...rest})=>rest),frames.at(-1).parts.map(({matrix,...rest})=>rest));frames.at(-1).parts=after;
 steps.push({...o,id:'op-'+(idx+1),sourceId,activeId:id,before,after,events,frames});
}
const final=snap(items);
assert.equal(final.length,3);for(const [i,p] of final.entries()){assert.deepEqual(p.size,[.76,.28,.02]);assert.deepEqual(p.center,[0,0,[.11,.60,1.09][i]]);}
const output={schema:1,title:'三层书架 · 隔板',coordinateFrame:'Arachne UI Z-up; positions/metres; X=width Y=depth Z=height',source:{commit:'e13511f5b8a3fb35b2b1791d1aa813054578fe67',kind:'native createModelTransform key evaluation + numericModelDelta eased teaching reconstruction; not original historical capture, native duplicate represented by a geometry copy using the verified translation kernel; no production project writes'},initial:steps[0].before,steps,final};
await fs.writeFile(process.argv[3]??new URL('./trace.generated.json',import.meta.url),JSON.stringify(output,null,2));
console.log('PASS 6 native end states, 150 native numeric poses, 3 final boards',JSON.stringify(final));
