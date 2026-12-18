import {daylight} from './world-texture.mjs';
import * as T from 'three';
import {vertexShader,fragmentShader} from './toon-shaders.mjs';
import {createToonComposite} from './toon-composite.mjs';

const roles=['standard','face','hair','eye','skin'];
const label=m=>m.userData.sourceMaterial||m.name;

// Matrices on the timeline are world deltas in Z-up coordinates. Only rotate
// the basis, never the translation about the bind pivot.
export function headAxes(pose,id){
  const m=id&&pose?.find(p=>p.kind==='bone'&&p.target===id)?.matrix;
  const axis=(i,s)=>new T.Vector3(s*m[0][i],s*m[2][i],-s*m[1][i]).normalize();
  return m?[axis(1,-1),axis(0,1)]:[new T.Vector3(0,0,1),new T.Vector3(1,0,0)];
}

export async function createToonPass(parser){
  const styles=new Map(),textures=new Map(),slots=new Map();
  const json=parser.json;
  async function load(index,data=false){
    if(!Number.isInteger(index))return null;
    const image=json.images?.[json.textures?.[index]?.source];
    if(!Number.isInteger(image?.bufferView)||image.uri)throw Error('卡通纹理必须内嵌');
    const key=index+':'+data;
    if(!textures.has(key)){
      const source=await parser.getDependency('texture',index);
      if(!source)throw Error('卡通纹理解码失败');
      const map=source.clone();
      map.colorSpace=data?T.NoColorSpace:T.SRGBColorSpace;
      map.wrapS=map.wrapT=T.ClampToEdgeWrapping;
      map.needsUpdate=true;
      textures.set(key,map);
    }
    return textures.get(key);
  }
  const composite=createToonComposite();
  function dispose(){
    for(const v of textures.values())v.dispose();
    for(const {fill,line} of slots.values()){fill.dispose();line.dispose();}
    composite.dispose();
    slots.clear();textures.clear();
  }
  try{
    for(const m of json.materials||[]){
      const style=m.extras?.arachneToon;
      if(!style)continue;
      styles.set(m.name,{...style,sphere:await load(style.sphere),ramp:await load(style.ramp),faceMap:await load(style.faceMap,true)});
    }
  }catch(e){dispose();throw e;}
  function slot(mesh,source){
    const existing=slots.get(mesh);
    if(existing){existing.style=styles.get(label(source))||{};return existing;}
    const style=styles.get(label(source))||{};
    const uniforms={};
    for(const key of ['pixel','width','fade','ink','mapTransform','tint','lightDir','faceForward','faceRight','baseMap','ramp','sphere','faceMap',
      'opacity','cutoff','shadow','bands','face','hair','eye','rim','power','specular','hasBase','hasRamp','hasFace','weighted','mode','role'])
      uniforms[key]={value:null};
    const shader=outline=>{
      const mat=new T.ShaderMaterial({uniforms,vertexShader,fragmentShader,defines:outline?{SHELL:1}:{},toneMapped:false});
      mat.defaultAttributeValues._arachne_edge=[1,1];
      return mat;
    };
    const fill=shader(false),line=shader(true);
    line.side=T.BackSide;
    const shell=new T.Mesh(mesh.geometry,line);
    shell.frustumCulled=false;shell.matrixAutoUpdate=false;
    const item={fill,line,shell,style,uniforms};slots.set(mesh,item);return item;
  }
  function draw(renderer,scene,camera,root,pose,look){
    const saved=[],meshes=[];
    root.traverseVisible(m=>{if(m.isMesh&&!Array.isArray(m.material)&&!m.userData.meshPaintPreview&&m.geometry.attributes.normal)meshes.push(m);});
    const [forward,right]=headAxes(pose,look.head);
    camera.updateMatrixWorld();
    const view=camera.matrixWorldInverse;
    forward.transformDirection(view);right.transformDirection(view);
    const a=look.lightAngle*Math.PI/180;
    const light=look.world?.mixed
      ?new T.Vector3().fromArray(daylight(look.world).direction)
      :new T.Vector3(Math.sin(a),.55,Math.cos(a));
    light.transformDirection(view);
    const size=renderer.getDrawingBufferSize(new T.Vector2());
    const pixel=new T.Vector2(2/size.x,2/size.y);
    try{
      for(const mesh of meshes){
        const source=mesh.material;
        // Only MMD surfaces explicitly tagged by the importer enter the toon pass.
        // Scene props keep their original PBR pipeline, normal maps and shadows.
        if(look.world?.mixed&&!styles.has(label(source)))continue;
        const {fill,line,shell,style,uniforms:u}=slot(mesh,source);
        const surface=Object.hasOwn(look.materials,label(source))?look.materials[label(source)]:null;
        const map=source.map;
        if(map?.matrixAutoUpdate)map.updateMatrix();
        const width=look.outline*(surface?.width??1);
        const ink=new T.Vector4().fromArray(style.ink??[.015,.011,.03,1]);
        const values={pixel,width,fade:look.distanceFade,ink,mapTransform:map?.matrix||new T.Matrix3(),
          tint:source.color||new T.Color(),lightDir:light,faceForward:forward,faceRight:right,
          baseMap:map??null,ramp:style.ramp??null,sphere:style.sphere??null,faceMap:style.faceMap??null,
          hasBase:!!map,hasRamp:!!style.ramp,hasFace:!!style.faceMap,
          weighted:style.role==='face'&&!!look.head,role:roles.indexOf(surface?.role??style.role??'standard'),
          mode:style.sphere?['none','multiply','add'].indexOf(style.mode):0,
          specular:new T.Vector3().fromArray(style.specular??[0,0,0]),power:style.power??20,
          opacity:source.opacity,cutoff:source.alphaTest};
        for(const k of ['bands','shadow','hair','eye','rim','face'])values[k]=look[k];
        for(const [k,v] of Object.entries(values))u[k].value=v;
        fill.side=source.side;fill.transparent=source.transparent;fill.depthWrite=source.depthWrite;
        line.transparent=source.transparent||ink.w<1;
        line.depthWrite=!line.transparent;
        saved.push([mesh,source,shell]);
        mesh.material=fill;
        if(width>0&&ink.w>0){
          shell.geometry=mesh.geometry;shell.layers.mask=mesh.layers.mask;
          shell.renderOrder=mesh.renderOrder+1;mesh.add(shell);
        }
      }
      composite.draw(renderer,scene,camera,look,size);
    }finally{
      for(const [mesh,source,shell] of saved){mesh.material=source;if(shell.parent)mesh.remove(shell);}
    }
  }
  return {draw,dispose};
}
