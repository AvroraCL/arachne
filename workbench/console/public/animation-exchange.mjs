import {boneBasis} from './animation-bone-basis.mjs';
import {base64Blocks} from './base64-blocks.mjs';
import {capacity} from './uv-selection-geometry.mjs';
import * as T from 'three';
import {prepareRig,applyRigOffsets,addGltfMeshes} from './animation-rig-data.mjs';
import {liveMotion} from './paint-delivery-options.mjs';

const RAD=Math.PI/180;
const zUp=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),Math.PI/2);
const yUp=zUp.clone().invert();
const unwrap=(angle,prev)=>prev===undefined?angle:angle+360*Math.round((prev-angle)/360);
// Both exchange conventions put the middle Euler axis second after remapping.
// Across a pole the canonical solution flips both outer axes by 180 degrees.
// Keep the equivalent solution nearest the last key for linear interpolation.
function continuousAngles(x,y,z,previous){
  x/=RAD;y/=RAD;z/=RAD;
  if(!previous?.length)return [x,y,z];
  const a=previous.at(-3),b=previous.at(-2),c=previous.at(-1);
  const near=(u,v,w)=>[unwrap(u,a),unwrap(v,b),unwrap(w,c)];
  const primary=near(x,y,z);
  if(Math.abs(Math.abs(y)-90)<1e-6){
    // At the pole only X - sign(Y)*Z is constrained. Share the change.
    const sign=Math.sign(y),prior=a-sign*c;
    const half=(unwrap(x-sign*z,prior)-prior)/2;
    return [a+half,primary[1],c-sign*half];
  }
  const alternate=near(x+180,180-y,z+180);
  const distance=([u,v,w])=>(u-a)**2+(v-b)**2+(w-c)**2;
  return distance(alternate)<distance(primary)?alternate:primary;
}

const clean=name=>T.PropertyBinding.sanitizeNodeName(name.replace(/[",:\r\n]/g,'_'));
const display=id=>id==='*'?'ArachneRoot':id;

// Bake solved poses, including IK and strip influence. Exchange local motion
// offsets for motion-only files. Restore bind transforms for full rig delivery.
export async function writeMotion(clip,type,data){
  const shapes=new Map(clip.shapes?.map(s=>[s.id,null]));
  const rows=new Map(),names=new Set();
  const bones=new Map(clip.bones?.map(b=>[b.id,b]));
  const sampler=liveMotion({...clip,markers:[]});
  const step=Math.max(1,Math.min(64,Math.floor(8192/Math.max(1,clip.tracks.length+bones.size))));
  let rig,lastYield=performance.now();
  async function bake({start:first,end}){
    const count=end-first+1;
    if(!Number.isInteger(count)||count<1||count>100001)throw Error('烘焙帧范围无效');
    for(const r of rows.values())r.translation.length=r.rotation.length=r.scale.length=0;
    for(const id of shapes.keys())shapes.set(id,null);
    if(count*(rows.size-Number(rows.has('rest')))>500000)throw Error('烘焙帧数过多，请缩短帧范围');
    for(let start=first;start<=end;start+=step){
      const n=Math.min(step,end-start+1);
      const channels=sampler.bake(start,n);
      for(const {kind,id:target,stride,values:v} of channels){
        if(kind==='shape'){
          if(data&&shapes.has(target)){
            if(!shapes.get(target))shapes.set(target,new Float32Array(count));
            const dst=shapes.get(target);
            // FBX stores percentages. Scale in f64 before rounding to f32.
            if(type==='fbx')for(let i=0;i<n;i++)dst[start-first+i]=100*v[i];
            else dst.set(v,start-first);
          }
          continue;
        }
        const id=kind+'/'+target;
        if(!rows.has(id)){
          const name=clean((kind==='bone'&&bones.get(target)?.name)||display(target));
          if(!name||names.has(name))throw Error('导出名称为空或重复，请重命名 · '+name);
          if(count*(rows.size+1)>500000)throw Error('烘焙帧数过多，请缩短帧范围');
          names.add(name);rows.set(id,{name,translation:[],rotation:[],scale:[]});
        }
        const {translation,rotation:r,scale}=rows.get(id);
        for(let i=0;i<v.length;i+=stride){
          translation.push(v[i],v[i+1],v[i+2]);
          const x=v[i+3],y=v[i+4],z=v[i+5],w=v[i+6],k=r.length;
          // Preserve hemisphere continuity across Rust batch boundaries.
          if(k&&x*r[k-4]+y*r[k-3]+z*r[k-2]+w*r[k-1]<0)r.push(-x,-y,-z,-w);
          else r.push(x,y,z,w);
          if(stride===10)scale.push(v[i+7],v[i+8],v[i+9]);
        }
      }
      if(!rows.size&&!(data&&shapes.size))throw Error('请先创建物体或骨骼动画');
      if(performance.now()-lastYield>24){
        await new Promise(resolve=>setTimeout(resolve,0));
        lastYield=performance.now();
      }
    }

    if(data){
      rig??=prepareRig(data,clip,rows,shapes);
      applyRigOffsets(rows.values());
    }
    return Array.from({length:count},(_,i)=>i/clip.fps);
  }
  const ranges=type!=='fbx'&&clip.clips?.length?clip.clips:[{name:'Motion',start:clip.start,end:clip.end}];
  try{
    const times=await bake(ranges[0]);
    const nodes=[...rows.values()];
    if(type==='fbx')return fbx(nodes,times,rig);
    return await gltf(nodes,rig,ranges,times,bake);
  }finally{sampler.close();}
}

async function gltf(rows,rig,ranges,firstTimes,bake){
  const payload=base64Blocks(),bufferViews=[],accessors=[];
  let size=0;
  function add(data,type,componentType=5126,limits=false){
    const ArrayType=componentType===5126?Float32Array:componentType===5125?Uint32Array:Uint16Array;
    const typed=data instanceof ArrayType?data:ArrayType.from(data);
    const bytes=new Uint8Array(typed.buffer,typed.byteOffset,typed.byteLength);
    const bufferView=bufferViews.push({buffer:0,byteLength:bytes.length,byteOffset:size})-1;
    payload.append(bytes);size+=bytes.length;
    const stride={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16}[type];
    const acc={bufferView,componentType,count:data.length/stride,type};
    if(limits){
      acc.min=Array(stride).fill(Infinity);acc.max=Array(stride).fill(-Infinity);
      for(let i=0;i<typed.length;i++){
        const j=i%stride,n=typed[i];
        acc.min[j]=Math.min(acc.min[j],n);acc.max[j]=Math.max(acc.max[j],n);
      }
    }
    return accessors.push(acc)-1;
  }
  const json={asset:{version:'2.0',generator:'Arachne'},scene:0,scenes:[{nodes:[]}],
    nodes:rows.map(({name})=>({name})),animations:[],accessors,bufferViews};
  let morphs;
  if(rig){
    json.meshes=[];json.skins=[];
    morphs=addGltfMeshes(json,rows,rig,add);
  }else json.scenes[0].nodes=rows.map((_,i)=>i);
  // Each animation owns its sampler indices. Only time accessors with the same
  // length can be reused, since all ranges use the same frame rate and start at 0.
  const clocks=new Map();
  for(const [index,range] of ranges.entries()){
    const times=index===0?firstTimes:await bake(range);
    if(!clocks.has(times.length))clocks.set(times.length,add(times,'SCALAR',5126,true));
    const input=clocks.get(times.length),channels=[],samplers=[];
    function animate(node,path,data,type){
      if(!data.length)return;
      const output=add(data,type);
      channels.push({target:{node,path},sampler:samplers.length});
      samplers.push({input,output,interpolation:'LINEAR'});
    }
    rows.forEach((r,node)=>{
      for(const path of ['translation','rotation','scale'])animate(node,path,r[path],path==='rotation'?'VEC4':'VEC3');
    });
    // Split primitives of one object usually share all morph channels.
    // Reuse the interleaved row only when the ordered sources match.
    let previous,weights;
    if(morphs)for(const [node,shapes] of morphs){
      const columns=shapes.map(s=>rig.shapeValues.get(s.id));
      if(columns.length!==previous?.length||columns.some((c,i)=>c!==previous[i])){
        weights=new Float32Array(times.length*columns.length);
        for(let i=0;i<columns.length;i++){
          const values=columns[i];
          if(values)for(let k=0;k<times.length;k++)weights[k*columns.length+i]=values[k];
        }
        previous=columns;
      }
      animate(node,'weights',weights,'SCALAR');
    }
    json.animations.push({name:range.name,channels,samplers});
  }
  // Only metadata goes through JSON.stringify. Avoid a second complete
  // binary buffer, a giant UTF-16 data URI and a copy of the final JSON.
  return new Blob([JSON.stringify(json).slice(0,-1),',"buffers":[{"uri":"data:application/octet-stream;base64,',
    ...payload.finish(),'","byteLength":'+size+'}]}'],{type:'model/gltf+json'});
}
// Binary FBX 7.4. Offsets are absolute, node headers are patched once all
// children have been emitted. Store translations in FBX's default centimetres.
function fbx(rows,times,rig){
  const encoder=new TextEncoder(),chunks=[];
  // Group the many tiny property and node records. A header can outlive
  // its current block, so keep that block writable until all children close.
  const blockSize=128*1024;
  let offset=0,serial=0,block=new Uint8Array(blockSize),start=0,used=0;
  function flush(){
    if(used>start)chunks.push(block.subarray(start,used));
    start=used;
  }
  function reserve(n){
    if(used+n>blockSize){flush();block=new Uint8Array(blockSize);start=used=0;}
    const at=used;used+=n;offset+=n;
    return at;
  }
  function put(bytes){
    if(bytes.byteLength>=blockSize){
      flush();chunks.push(bytes);offset+=bytes.byteLength;
      return;
    }
    const at=reserve(bytes.byteLength);
    block.set(bytes instanceof Uint8Array?bytes:new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength),at);
  }
  function byte(value){
    const at=reserve(1);
    block[at]=value;
  }
  const u32=n=>new Uint32Array([n]),long=n=>new BigInt64Array([BigInt(n)]),real=n=>new Float64Array([n]);
  function field(v){
    if(v.array){byte(100);put(new Uint32Array([v.array.length,0,v.array.byteLength]));put(v.array);return;}
    const str=typeof v==='string';
    const type=str?'S':v instanceof Uint32Array?'I':v instanceof BigInt64Array?'L':
      v instanceof Float64Array?'D':v instanceof Float32Array?'f':v instanceof Int32Array?'i':'l';
    byte(type.charCodeAt(0));
    if(str){const b=encoder.encode(v);put(u32(b.length));put(b);return;}
    if(type===type.toLowerCase())put(new Uint32Array([v.length,0,v.byteLength]));
    put(type==='l'?v.data:v);
  }
  const tags=new Map();
  function node(name,args,children){
    if(!tags.has(name))tags.set(name,encoder.encode(name));
    const tag=tags.get(name),at=reserve(12),header=new DataView(block.buffer,at,12);
    byte(tag.length);put(tag);
    const fields=offset;
    for(const arg of args)field(arg);
    header.setUint32(4,args.length,true);header.setUint32(8,offset-fields,true);
    if(children){children();put(new Uint8Array(13));}
    header.setUint32(0,offset,true);
  }
  const prop=(name,type,sub,flags,...values)=>node('P',[name,type,sub,flags,...values]);
  const links=[];
  const link=(child,parent,key)=>links.push([key?'OP':'OO',long(child),long(parent),...(key?[key]:[])]);
  function object(type,label,sub,children){
    const id=++serial;
    const klass=['Cluster','BlendShapeChannel'].includes(sub)?'SubDeformer':type.replace(/^Animation/,'Anim');
    node(type,[long(id),label+'\0\x01'+klass,sub],children);
    return id;
  }
  put(encoder.encode('Kaydara FBX Binary  \0\x1a\0'));put(u32(7400));
  node('FBXHeaderExtension',[],()=>{
    node('FBXHeaderVersion',[u32(1003)]);node('FBXVersion',[u32(7400)]);node('Creator',['Arachne']);
  });
  node('GlobalSettings',[],()=>{
    node('Version',[u32(1000)]);
    node('Properties70',[],()=>{
      for(const [name,n] of [['UpAxis',1],['UpAxisSign',1],['FrontAxis',2],['FrontAxisSign',-1],['CoordAxis',0],['CoordAxisSign',1]])
        prop(name,'int','Integer','',u32(n));
      prop('UnitScaleFactor','double','Number','',real(1));
    });
  });
  const ticks=BigInt64Array.from(times,t=>BigInt(Math.round(t*46186158000)));
  node('Objects',[],()=>{
    const stack=object('AnimationStack','Motion','',()=>node('Properties70',[],()=>{
      for(const prefix of ['Local','Reference']){
        prop(prefix+'Start','KTime','Time','',long(0));
        prop(prefix+'Stop','KTime','Time','',long(ticks.at(-1)));
      }
    }));
    const layer=object('AnimationLayer','Base','',()=>node('Version',[u32(100)]));
    link(layer,stack);
    const models=new Map(),rotation=new T.Quaternion(),euler=new T.Euler();
    const component=(values,axis)=>{
      const result=new Float32Array(times.length);
      for(let i=0;i<result.length;i++)result[i]=values[i*3+axis];
      return result;
    };
    for(const r of rows){
      const angles=[];
      for(let i=0;i<r.rotation.length;i+=4){
        const e=euler.setFromQuaternion(rotation.fromArray(r.rotation,i),'ZYX');
        angles.push(...continuousAngles(e.x,e.y,e.z,angles));
      }
      const parts=[['T','Translation',r.translation.map(x=>100*x)],['R','Rotation',angles],['S','Scaling',r.scale]];
      const model=object('Model',r.name,r.bind?'LimbNode':'Null',()=>{
        node('Version',[u32(232)]);
        node('Properties70',[],()=>{
          for(const [,name,values] of parts){
            const initial=r.bind?(name==='Translation'?r.rest.map(x=>100*x):name==='Scaling'?[1,1,1]:[0,0,0]):values.slice(0,3);
            prop('Lcl '+name,'Lcl '+name,'','A',...(initial.length?initial:[1,1,1]).map(real));
          }
        });
      });
      models.set(r,model);
      if(r.bind)link(object('NodeAttribute',r.name,'LimbNode',()=>node('TypeFlags',['Skeleton'])),model);
      for(const [tag,label,values] of parts){
        if(!values.length)continue;
        const channel=object('AnimationCurveNode',tag,'',()=>node('Properties70',[],()=>{
          for(let i=0;i<3;i++)prop('d|'+'XYZ'[i],'Number','','A',real(values[i]));
        }));
        link(channel,layer);link(channel,model,'Lcl '+label);
        for(let i=0;i<3;i++){
          const curve=object('AnimationCurve','','',()=>{
            node('Default',[real(values[i])]);node('KeyVer',[u32(4008)]);
            node('KeyTime',[{data:ticks,length:ticks.length,byteLength:ticks.byteLength}]);
            node('KeyValueFloat',[component(values,i)]);
            node('KeyAttrFlags',[Int32Array.of(4)]);
            node('KeyAttrDataFloat',[Float32Array.of(0,0,0,0)]);
            node('KeyAttrRefCount',[Int32Array.of(times.length)]);
          });
          link(curve,channel,'d|'+'XYZ'[i]);
        }
      }
    }
    for(const [r,id] of models)link(id,models.get(r.parent)||0);
    if(!rig)return;
    const doubles=v=>({array:Float64Array.from(v)}),cm=v=>v*100;
    const matrix=p=>doubles(new T.Matrix4().makeTranslation(...p.map(cm)).toArray());
    let silent;
    const bind=new Map();
    for(const [r,id] of models)if(r.bind)bind.set(id,r.bind);
    for(const [n,m] of rig.meshes.entries()){
      const label=clean(m.name)+'_'+n;
      const geom=object('Geometry',label,'Mesh',()=>{
        node('GeometryVersion',[u32(124)]);
        node('Vertices',[doubles(m.positions.map(cm))]);
        node('PolygonVertexIndex',[Int32Array.from(m.indices,(v,i)=>i%3===2?~v:v)]);
        const attributes=[];
        for(const [type,values,prop] of [['Normal',m.normal,'Normals'],['UV',m.uv,'UV']]){
          if(!values.length)continue;
          const tag='LayerElement'+type;attributes.push(tag);
          node(tag,[u32(0)],()=>{
            node('Version',[u32(101)]);node('Name',[type]);
            node('MappingInformationType',['ByVertice']);node('ReferenceInformationType',['Direct']);
            node(prop,[doubles(values)]);
          });
        }
        node('Layer',[u32(0)],()=>{
          node('Version',[u32(100)]);
          for(const tag of attributes)node('LayerElement',[],()=>{node('Type',[tag]);node('TypedIndex',[u32(0)]);});
        });
      });
      const model=object('Model',label,'Mesh',()=>{node('Version',[u32(232)]);node('Properties70',[],()=>{});});
      link(geom,model);link(model,m.weights.length?0:models.get(m.parent)||0);
      if(m.weights.length){
        bind.set(model,[0,0,0]);
        const skin=object('Deformer',label,'Skin',()=>node('Version',[u32(101)]));link(skin,geom);
        const groups=new Map();
        m.weights.forEach((pairs,i)=>{for(const [id,w] of pairs){
          if(!groups.has(id))groups.set(id,{indices:[],values:[]});
          const group=groups.get(id);group.indices.push(i);group.values.push(w);
        }});
        for(const [id,{indices,values}] of groups){
          const joint=rig.joints.get(id);
          const cluster=object('Deformer',joint.name,'Cluster',()=>{
            node('Version',[u32(100)]);node('Indexes',[Int32Array.from(indices)]);node('Weights',[doubles(values)]);
            node('Transform',[matrix(joint.bind.map(x=>-x))]);node('TransformLink',[matrix(joint.bind)]);
          });
          link(cluster,skin);link(models.get(joint),cluster);
        }
      }
      if(m.shapes.length){
        const morph=object('Deformer',label,'BlendShape',()=>node('Version',[u32(100)]));link(morph,geom);
        for(const s of m.shapes){
          const name=clean(s.name),indices=s.indices,delta=s.delta.map(cm);
          const shape=object('Geometry',name,'Shape',()=>{
            node('Version',[u32(100)]);node('Indexes',[Int32Array.from(indices)]);node('Vertices',[doubles(delta)]);
          });
          const blend=object('Deformer',name,'BlendShapeChannel',()=>{
            node('Version',[u32(100)]);node('DeformPercent',[real(0)]);node('FullWeights',[doubles([100])]);
            node('Properties70',[],()=>prop('DeformPercent','Number','','A',real(0)));
          });
          link(shape,blend);link(blend,morph);
          const channel=object('AnimationCurveNode','DeformPercent','',()=>node('Properties70',[],()=>prop('d|DeformPercent','Number','','A',real(0))));
          link(channel,layer);link(channel,blend,'DeformPercent');
          const curve=object('AnimationCurve','','',()=>{
            node('Default',[real(0)]);node('KeyVer',[u32(4008)]);
            node('KeyTime',[{data:ticks,length:ticks.length,byteLength:ticks.byteLength}]);
            // Muted shapes still need zero influence on every frame.
            node('KeyValueFloat',[rig.shapeValues.get(s.id)??(silent??=new Float32Array(times.length))]);
            node('KeyAttrFlags',[Int32Array.of(4)]);node('KeyAttrDataFloat',[Float32Array.of(0,0,0,0)]);node('KeyAttrRefCount',[Int32Array.of(ticks.length)]);
          });
          link(curve,channel,'d|DeformPercent');
        }
      }
    }
    if(bind.size)object('Pose','BindPose','BindPose',()=>{
      node('Type',['BindPose']);node('Version',[u32(100)]);node('NbPoseNodes',[u32(bind.size)]);
      for(const [id,p] of bind)node('PoseNode',[],()=>{node('Node',[long(id)]);node('Matrix',[matrix(p)]);});
    });
  });
  node('Connections',[],()=>{for(const link of links)node('C',link);});
  put(new Uint8Array(13));
  put(Uint8Array.of(250,188,171,9,208,200,212,102,177,118,251,131,28,247,38,126));
  put(new Uint8Array(16-offset%16));put(u32(0));put(u32(7400));put(new Uint8Array(120));
  put(Uint8Array.of(248,90,140,106,222,245,217,126,236,233,12,227,117,143,41,11));
  flush();
  return new Blob(chunks,{type:'application/octet-stream'});
}

async function load(files){
  const file=files.find(f=>/\.(fbx|gltf|glb)$/i.test(f.name));
  if(!file)throw Error('请选择 FBX 或 glTF 动画文件');
  const urls=new Map(),manager=new T.LoadingManager();
  manager.setURLModifier(path=>{
    if(/^(data|blob):/i.test(path))return path;
    const name=decodeURIComponent(path.split(/[/\\]/).at(-1));
    const bin=files.find(f=>f.name===name);
    if(!bin)throw Error('请同时选择配套文件 · '+name);
    if(!urls.has(name))urls.set(name,URL.createObjectURL(bin));
    return urls.get(name);
  });
  try{
    const bytes=await file.arrayBuffer();
    if(/\.fbx$/i.test(file.name)){
      const {FBXLoader}=await import('three/addons/loaders/FBXLoader.js');
      const group=new FBXLoader(manager).parse(bytes,'');
      return {scene:group,animations:group.animations,scale:(group.userData.unitScaleFactor??1)/100};
    }
    const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
    const {animations,scene}=await new GLTFLoader(manager).parseAsync(bytes,'');
    return {animations,scene,scale:1};
  }finally{for(const url of urls.values())URL.revokeObjectURL(url);}
}

export async function readMotion(files,s,retarget=false){
  const {animations,scale,scene}=await load(files);
  if(!animations.length)throw Error('文件里没有可读的动画');
  const index=animations.length===1?0:Number(prompt('选择动作序号\n'+animations.map((a,i)=>(i+1)+' · '+a.name).join('\n'),'1'))-1;
  const anim=animations[index];
  if(!anim)throw Error('没有选择动作');
  if(retarget){
    const {chooseRetarget}=await import('./motion-retarget.mjs');
    return chooseRetarget(anim,scene,scale,s);
  }
  const lookup=new Map(),groups=new Map(),missed=new Set();
  for(const kind of ['object','bone']){
    for(const [target,label] of s.entries(kind)){
      const id=kind+'/'+target;
      for(const key of [clean(display(target)),clean(label)]){
        const prev=lookup.get(key);
        lookup.set(key,prev===undefined||prev?.id===id?{id,kind,target}:null);
      }
    }
  }
  const {clip,frame}=s;
  const previous=new Map(clip.tracks.map(t=>[t.kind+'/'+t.target,t]));
  for(const t of anim.tracks){
    const m=/^(.*)\.(position|quaternion|scale)$/.exec(t.name);
    if(!m)continue;
    const dest=lookup.get(clean(m[1]));
    if(!dest||previous.get(dest.id)?.locked){
      missed.add(m[1]);continue;
    }
    if(dest.kind==='bone'&&m[2]==='scale')continue;
    if(!groups.has(dest.id))groups.set(dest.id,{...dest,curves:{}});
    groups.get(dest.id).curves[m[2]]=t.createInterpolant();
  }
  if(!groups.size)throw Error('没有同名且未锁定的物体或骨骼，请检查目标名称');
  const tracks=clip.tracks.filter(o=>!groups.has(o.kind+'/'+o.target));
  const frames=Math.round(anim.duration*clip.fps),end=Math.max(clip.end,frame+frames);
  if(!Number.isFinite(frames)||frames<0||end>100000||tracks.reduce((n,t)=>n+t.keys.length,0)+(frames+1)*groups.size>capacity.keys)
    throw Error('导入后将超出工程关键帧限制，请缩短动作或降低帧率');
  const bones=new Map(clip.bones?.map(b=>[b.id,b]));
  for(const {kind,target,curves:c} of groups.values()){
    const keys=[],bone=kind==='bone',joint=bone&&bones.get(target);
    // Motion-only files store solved parent-space offsets in Y-up axes.
    // Local FK channels also need the inverse of the joint's rest basis.
    const basis=joint?.local?new T.Quaternion().setFromRotationMatrix(boneBasis(joint)).invert().multiply(zUp):zUp;
    const inverse=basis===zUp?yUp:basis.clone().invert();
    for(let i=0;i<=frames;i++){
      const sec=i===frames?anim.duration:i/clip.fps;
      const [x,y,z]=c.position?.evaluate(sec)??[0,0,0];
      const q=new T.Quaternion();
      if(c.quaternion)q.fromArray(c.quaternion.evaluate(sec)).normalize();
      if(bone)q.premultiply(basis).multiply(inverse);
      const e=new T.Euler().setFromQuaternion(q,bone?'ZYX':'YZX');
      const angles=bone?[e.x,e.y,e.z]:[e.x,-e.z,e.y];
      const offset=joint?.local?new T.Vector3(x,y,z).applyQuaternion(basis).multiplyScalar(scale).toArray():[x*scale,-z*scale,y*scale];
      const values=[...offset,...continuousAngles(...angles,keys.at(-1)?.values.slice(3,6))];
      if(!bone){
        const [u,v,w]=c.scale?.evaluate(sec)??[1,1,1];
        values.push(u,w,v);
      }
      keys.push({frame:frame+i,values,interpolation:'linear'});
    }
    // Motion channels are relative offsets. Replacing their keys should
    // leave the destination's existing parent transform in place.
    const parent=previous.get(kind+'/'+target)?.parent;
    tracks.push({kind,target,keys,...parent&&{parent}});
  }
  return {summary:'从第 '+frame+' 帧导入 '+(frames+1)+' 帧，替换 '+groups.size+' 条同名变换轨道，跳过 '+missed.size+' 个目标。原有驱动和片段仍会生效。继续？',patch:{tracks,end}};
}
