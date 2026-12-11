import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
const [dir,url,action]=process.argv.slice(2);
if(!dir||!url||!['start','info','finish','marks','scene','package','verify','render'].includes(action)){
 throw Error('Expected output directory, local workbench URL and build step (see README.md)');
}
const origin=new URL(url).origin;
if(new URL(origin).hostname!=='127.0.0.1')throw Error('Use a local workbench');
const file=name=>path.join(dir,name);
async function api(route,body,type='application/json'){
 const r=await fetch(origin+route,body?{method:'POST',headers:{Origin:origin,'Content-Type':type},body:type==='application/json'?JSON.stringify(body):body}:{});
 if(!r.ok)throw Error(route+' '+r.status+' '+(await r.text()).slice(0,400));
 return r.json();
}
const projectFile=file("stage.id");
const title="M-01 · 逐野号四足科考机器人";
if(action==='start'){
 const doc=await api('/api/projects/model-import?material=0&textures=blank&name='+encodeURIComponent(title),await fs.readFile(file("M01.glb")),'model/gltf-binary');
 console.log(doc.id,doc.name,doc.source.material,doc.canvas,doc.paint.layers.length);
 await fs.writeFile(projectFile,doc.id);
 process.exit(0);
}
const route='/api/projects/'+(await fs.readFile(projectFile,'utf8')).trim();
const paint=route+'/paint';
let doc=await api(route);
if(doc.name!==title||doc.source.material!=='Porcelain')throw Error('Unexpected staging project');
const edit=async operations=>doc=await api(paint+'/commands',{revision:doc.revision,operations});
if(action==='info'){
 const scene=await api(paint+'/render-objects');
 console.log(scene.materials,Object.keys(scene.visibility).length,Object.keys(scene.visibility).slice(0,15),Object.keys(doc.paint));
}
const atlas=JSON.parse(await fs.readFile(file('atlas.json')));
const names={Keel:'承力底盘',Spine:'中框',Dorsal:'陶瓷白上盖',Service:'检修盖',Radiator:'散热格栅',Tail:'尾灯护板',
 Flank:'侧舱盖',Rail:'搬运扶手',Battery:'电池盒',Telemetry:'遥测天线',Scanner_mount:'扫描座',Lidar:'激光扫描仪',
 Gimbal:'云台',Cowl:'头部装甲',Chin:'下颌护边',Visor_seal:'面罩密封圈',Visor:'遮光面罩',Bridge:'状态指示灯',Optic:'光学传感器',Ear:'耳轴',Marker:'轮廓灯',
 Pivot:'髋轴',Shoulder:'肩壳',Drive:'驱动盘',Femur:'大腿连杆',Guard:'大腿护甲',Knee:'膝关节',Tibia:'小腿骨架',Gaiter:'小腿护套',Piston:'减震杆',Harness:'线束',Ankle:'踝轴',Shoe:'脚背',Sole:'防滑脚垫'};
const limbs={RF:'右前',LF:'左前',RR:'右后',LR:'左后'};
function label(id){
 if(names[id])return names[id];
 const [a,b]=id.split('_');
 if(limbs[a])return limbs[a]+' · '+names[b];
 return (b==='L'?'左':'右')+' · '+names[a];
}
const entries=[...new Set(atlas.flatMap(m=>m.parts.map(p=>p.name)))];
const sets=['暖白 · 陶瓷面漆','橙色 · 高可视安全漆','石墨 · 硬质阳极氧化','钛银 · 拉丝合金','炭黑 · 耐磨橡胶','光学 · 蓝膜镜片','青蓝 · 发光阵列','玄武 · 金属底座'];
const stack=m=>m===0?doc.paint:doc.paint.textureSets[atlas[m].name];
const scope=(m,op)=>m===0?op:{op:'textureSet',name:atlas[m].name,edit:op};
function fill(m,name,values,patch={}){
 const channels={color:false,roughness:false,metallic:false,normal:false};
 for(const k of Object.keys(values))channels[k]=true;
 return scope(m,{op:'add',kind:'fill',patch:{name,channels,values:{color:atlas[m].color,metallic:atlas[m].metallic,roughness:atlas[m].roughness,...values},...patch}});
}
if(action==='finish'){
 if(doc.revision!==0)throw Error('Use a fresh stage');
 const limits=[17,27,16,8,15,4,8,12];
 for(const [m,slot] of atlas.entries()){
    const parts=slot.parts.slice(0,limits[m]);
    const {color,metallic,roughness}=slot;
    const base=fill(m,sets[m],{color,metallic,roughness,...(m===6?{emission:'#18ccf2'}:{})});
    const layers=parts.map(({name},i)=>{
      const values={roughness:Math.round(100*(roughness+[0.04,-0.05,0.07,-0.02,0.02][i%5]))/100};
      if(m===6)values.emission=name.startsWith('Battery')?'#ff7825':name.startsWith('Optic')?'#37faff':'#12b3e1';
      if(m===5)values.color=name.startsWith('Optic')?'#07394a':name==='Visor'?'#11202a':'#174559';
      if(m===3)values.metallic=name.endsWith('Piston')?0.96:0.72;
      if(m===4)values.color=name.endsWith('Sole')?'#332e2a':'#151a21';
      return fill(m,label(name)+' · '+(m===6?'灯芯':m===5?'镀膜':m===4?'胶料':'光泽'),values,{maskEnabled:true,maskBase:0});
    });
    await edit([base,...layers]);
    const byName=stack(m).layers.slice(-parts.length);
    // Paint strokes use top-down texture coordinates, as does the GLB atlas.
    await edit(parts.map(({rect},i)=>scope(m,{op:'stroke',id:byName[i].id,target:'mask',
        stroke:{uv:true,rect,value:1,opacity:1}})));
    console.log(slot.name,stack(m).layers.length,stack(m).layers.at(-1).maskStrokes?.length);
 }
}
if(action==='marks'){
 for(const m of [0,1]){
    const ops=[];
    for(const [type,name,color,roughness,metallic,opacity] of [
      ['ink',m?'小腿 · 夹点警告':'机身 · M-01 丝印与腿号','#172333',0.49,0.12,1],
      ['stripe',m?'护套 · 反光带':'检修舱 · 安全橙斜纹',m?'#f9ebcc':'#ff6315',0.36,0.14,1],
      ['scuff','漆边 · 砂砾划痕','#63666a',0.28,0.78,0.82],
      ['dust','野外 · 风沙积尘','#a37851',0.89,0.02,0.69]]){
        const data=(await fs.readFile(file(m+'-'+type+'.png'))).toString('base64');
        const {document,asset}=await api(paint+'/assets',{name:name+'.png',data,revision:doc.revision});
        doc=document;
        ops.push(fill(m,name,{color,roughness,metallic},{mask:asset.id,maskEnabled:true,opacity}));
    }
    await edit(ops);
    console.log(atlas[m].name,stack(m).layers.slice(-4).map(l=>l.name));
 }
}
const camera=(eye,target=[0,0.36,0.06],fov=34)=>({projection:'perspective',eye,target,up:[0,1,0],fov,orthoHeight:1.25});
const light=(id,name,position,color,intensity,width,height)=>({id,name,position,color,intensity,width,height,enabled:true});
const rig=(environmentColor,environmentStrength,ground,lights)=>({preset:'custom',lightStrength:1,environmentColor,environmentStrength,rotation:0,ground:{enabled:true,color:ground},lights});
const studio=rig('#c8d5e3',0.52,'#747e86',[
 light('main','左前 · 暖色柔光',[-1.3,1.9,1.6],'#ffebd4',3.9,1.8,1.1),
 light('bounce','右前 · 天光',[1.45,0.9,1.4],'#d5edff',2.1,1.3,1.5),
 light('edge','后方 · 轮廓条灯',[0.5,1.5,-1.6],'#fff9e9',4.6,1.7,0.34)]);
const twilight=rig('#7590bc',0.23,'#252939',[
 light('main','蓝调 · 侧光',[-1.5,1.25,1.1],'#95dbff',3.7,1.1,1.7),
 light('bounce','蓝调 · 面部补光',[0.8,0.35,1.6],'#c4dfff',0.9,1.3,0.5),
 light('edge','黄昏 · 轮廓光',[0.7,1.1,-1.4],'#ff974c',6,1.5,0.4)]);
const views=[
 ['hero','逐野 · 三分之四正面',camera([1.43,1.12,1.36],[0,0.32,0.06]),studio],
 ['night','黄昏 · 双目巡航',camera([-0.91,0.59,1.65]),twilight],
 ['eye','近摄 · 双目光学头',camera([0.28,0.68,1.06],[0,0.52,0.35],29),studio],
 ['panel','俯视 · 检修盖丝印',camera([0,1.31,0.06],[0,0.57,-0.02],33),studio],
 ['drive','细节 · 右前传动',camera([1.03,0.49,0.55],[0.24,0.31,0.2],39),studio],
 ['rear','背面 · 天线与散热',camera([1.03,1.12,-1.43]),twilight]
];
if(action==='scene'){
 const groups=new Map([['body','01 · 承力机身'],['head','02 · 双目感知'],...Object.entries(limbs).map(([id,where],i)=>[id,'0'+(i+3)+' · '+where+'腿'])]);
 const group=n=>limbs[n.split('_')[0]]?n.split('_')[0]:/^(Cowl|Gimbal|Visor|Chin|Optic|Bridge|Ear|Marker)/.test(n)?'head':'body';
 await edit([{op:'renameObjects',names:Object.fromEntries(entries.map(n=>[n,label(n)]))},
   ...Array.from(groups,([id,name])=>({op:'sceneCollections',action:'add',id,name,objects:entries.filter(n=>group(n)===id)}))]);
 await edit([{op:'renderLighting',lighting:studio},{op:'renderCamera',camera:views[0][2]},
   ...views.map(([id,name,camera,lighting])=>({op:'renderBookmark',action:'add',id,patch:{name,camera,lighting,optics:'source'}})),
   {op:'renderPreset',preset:{version:2,framing:'saved',width:2400,height:1800,samples:128,maxBounces:8,transparent:false,fileFormat:'PNG',bitDepth:null}}]);
 console.log(doc.paint.renderBookmarks.length,doc.paint.sceneCollections.collections.length);
}
if(action==='package'){
 await api(paint+'/save-checkpoint',{revision:doc.revision});
 let job=await api(paint+'/backup',{revision:doc.revision});
 for(let i=0;i<450&&job.status!=='completed';i++){
    if(job.status==='failed')throw Error(job.error);
    await wait(400);job=await api(route+'/jobs/'+job.id);
 }
 if(job.status!=="completed"||!job.portable)throw Error('Incomplete archive');
 const res=await fetch(origin+job.archiveUrl);
 if(!res.ok)throw Error('Archive unavailable');
 const bytes=Buffer.from(await res.arrayBuffer());
 await fs.writeFile(file('M-01.arcd'),bytes);
 console.log(bytes.length,doc.name,doc.revision);
}
if(action==='render'){
 let job=await api(paint+'/render',{revision:doc.revision,requestId:crypto.randomUUID(),useProjectCamera:true,
   settings:{width:1120,height:840,samples:96,maxBounces:4,device:'cpu',transparent:false}});
 console.log('Render',job.id);
 for(let i=0;i<900&&job.status!=='completed';i++){
   if(job.status==='failed'||job.status==='cancelled')throw Error(job.error||job.status);
   await wait(1500);job=await api(route+'/jobs/'+job.id);
   if(i%20===0)console.log(job.status,job.progress);
 }
 if(job.status!=="completed")throw Error("Render timeout");
 const image=await fetch(origin+job.renderUrl);
 if(!image.ok)throw Error('No render');
 await fs.writeFile(file('M-01.png'),Buffer.from(await image.arrayBuffer()));
}
if(action==='verify'){
 const {default:assert}=await import('node:assert/strict');
 const restored=await api('/api/projects/paint-import',await fs.readFile(file('M-01.arcd')),'application/zip');
 const copy='/api/projects/'+restored.id;
 console.log('Reopened',restored.id,restored.name);
 for(const key of ['layers','textureSets','objectNames','sceneCollections','renderCamera','renderLighting','renderBookmarks','renderPreset']){
   assert.deepEqual(restored.paint[key],doc.paint[key],key);
 }
 const scene=await api(copy+'/paint/render-objects');
 assert.equal(Object.keys(scene.visibility).length,80);
 assert.equal(scene.materials.length,8);
 assert.equal(Object.keys(restored.paint.assets).length,8);
 assert.equal(restored.paint.sceneCollections.collections.length,6);
 assert.equal(Object.keys(restored.paint.sceneCollections.members).length,80);
 assert.equal(restored.paint.renderBookmarks.length,6);
 async function preview(revision,textureSet){
   const frame=await fetch(origin+copy+'/paint/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
     body:JSON.stringify({revision,resolution:256,textureSet})});
   if(!frame.ok)throw Error(await frame.text());
   return Buffer.from(await frame.arrayBuffer());
 }
 let layers=0,masks=0;
 const originals=[];
 for(const [m,slot] of atlas.entries()){
   const entries=stack(m).layers;
   layers+=entries.length;
   const pixels=await preview(restored.revision,slot.name);
   originals.push(pixels);
   for(const layer of entries.filter(l=>l.maskStrokes)){
     const part=slot.parts.find(p=>layer.name.startsWith(label(p.name)+' · '));
     const [u,v,r,b]=part.rect;
     assert.deepEqual(layer.maskStrokes[0].rect,[u,v,r,b]);
     // An island group can have empty space at its center. Sample a painted face.
     const area=([,x,y,w,h])=>(w-x)*(h-y);
     const [,x,y,w,h]=part.faces.reduce((a,b)=>area(a)>area(b)?a:b);
     const offset=(Math.floor(128*(y+h))*256+Math.floor(128*(x+w)))*6;
     if(m>1)assert.ok(Math.abs(pixels[offset+4]-255*layer.values.roughness)<2,slot.name+' '+layer.name+' '+pixels[offset+4]+' / '+layer.values.roughness);
     masks++;
   }
 }
 console.log({layers,masks});
 assert.equal(layers,123);
 assert.equal(masks,107);

 // Repaint only the reopened copy and check the actual channel pixels.
 const coat=restored.paint.layers[0];
 const blue=await api(copy+'/paint/commands',{revision:restored.revision,operations:[
   {op:'update',id:coat.id,patch:{values:{...coat.values,color:'#305d95'}}}
 ]});
 const changed=await preview(blue.revision,'Porcelain');
 let changedPixels=0,retainedInk=0;
 for(let i=0;i<changed.length;i+=6){
   const before=originals[0].readUIntBE(i,3);
   const after=changed.readUIntBE(i,3);
   if(after!==before)changedPixels++;
   if(before===0x172333&&after===before)retainedInk++;
   assert.equal(changed.readUIntBE(i+3,3),originals[0].readUIntBE(i+3,3));
 }
 assert.ok(changedPixels>10000&&retainedInk>20);
 assert.ok((await preview(blue.revision,'Signal')).equals(originals[1]));
 const undone=await api(copy+'/paint/undo',{revision:blue.revision});
 assert.ok((await preview(undone.revision,'Porcelain')).equals(originals[0]));
 console.log({changedPixels,retainedInk,undo:true});
}
