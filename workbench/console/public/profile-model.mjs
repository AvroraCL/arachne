import {BufferAttribute,BufferGeometry,Group,Mesh,MeshStandardMaterial} from 'three';
import {SVGLoader} from 'three/addons/loaders/SVGLoader.js';
import {buildProfileGlb,buildProfileMeshes} from './uv-selection-geometry.mjs';

const defaults={base:0,depth:4,bevel:0,metalness:0,roughness:.48,pitch:0};
function settings(node,owner){
  const values={};
  for(const [key,fallback] of Object.entries(defaults)){
    const text=node.getAttribute('data-'+key)??owner.getAttribute('data-'+key);
    values[key]=text===null?fallback:Number(text);
  }
  values.form=node.getAttribute('data-form')??owner.getAttribute('data-form')??'extrude';
  validate(values);
  return values;
}
function validate({base,depth,bevel,metalness,roughness,form='extrude',pitch=0}){
  if(!['extrude','dome'].includes(form)||!Number.isFinite(pitch))throw Error('请选择有效的轮廓造型并输入俯仰角');
  if(![base,depth,bevel,metalness,roughness].every(Number.isFinite)||depth<=0||bevel<0||(form==='extrude'&&bevel>=depth/2)||
     metalness<0||metalness>1||roughness<0||roughness>1)
    throw Error('厚度须大于零，倒角须小于半厚，金属度和粗糙度须在 0 到 1 之间');
}
export function readProfiles(text){
  const xml=new DOMParser().parseFromString(text,'image/svg+xml');
  if(xml.documentElement.localName!=='svg'||xml.querySelector('parsererror'))throw Error('SVG 轮廓文件无效');
  if(xml.querySelector('use,text,image,mask,clipPath,linearGradient,radialGradient,pattern,script,foreignObject'))
    throw Error('请将文字、实例和裁剪外观展开成实色填充轮廓');
  if([...xml.querySelectorAll('*')].some(node=>[...node.attributes].some(a=>/^on/i.test(a.localName))))
    throw Error('请导出不含事件处理程序的静态 SVG 轮廓');
  const {paths}=new SVGLoader().parse(text),parts=new Map();
  for(const path of paths){
    const {node,style}=path.userData;
    if(style.visibility==='hidden'||style.display==='none'||Number(style.fillOpacity)===0)continue;
    if(style.stroke&&style.stroke!=='none'&&Number(style.strokeWidth)!==0)
      throw Error('请先将 SVG 描边转为填充轮廓');
    if(style.fill==='none')continue;
    const shapes=SVGLoader.createShapes(path);
    if(!shapes.length)continue;
    const owner=node.closest('g[id]')||node;
    const name=owner.id||'轮廓 '+(parts.size+1);
    const color=path.color.getHexString(),key=name+'\n'+color;
    if(!parts.has(key)){
      const label=[...parts.values()].some(p=>p.name===name)?name+' #'+color:name;
      parts.set(key,{name:label,color:path.color.clone(),shapes:[],nodes:[],...settings(node,owner)});
    }
    parts.get(key).shapes.push(...shapes);
    parts.get(key).nodes.push(node);
  }
  if(!parts.size)throw Error('SVG 中没有可挤出的实色填充轮廓');
  return [...parts.values()];
}

export function profileSource(parts){
  for(const part of parts){
    validate(part);
    for(const node of part.nodes){
      for(const key of Object.keys(defaults))node.setAttribute('data-'+key,part[key]);
      node.setAttribute('data-form',part.form);
    }
  }
  return new XMLSerializer().serializeToString(parts[0].nodes[0].ownerDocument);
}

function profileInput(parts,includeFinish=false){
  const points=ring=>ring.map(({x,y})=>[x,y]);
  return parts.map(part=>{
    validate(part);
    const {base,depth,bevel,pitch,form}=part;
    const shapes=part.shapes.map(shape=>{
      if(form==='dome')return {outline:points(shape.getPoints(16)),holes:shape.holes.map(()=>[])};
      const {shape:outline,holes}=shape.extractPoints(12);
      return {outline:points(outline),holes:holes.map(points)};
    });
    const finish=includeFinish?{
      name:part.name,color:part.color.toArray(),metalness:part.metalness,roughness:part.roughness
    }:undefined;
    return {base,depth,bevel,pitch,form,shapes,finish};
  });
}

export function profileScene(parts){
  const scene=new Group();
  for(const [i,{pivot,position,normal,uv,indices}] of buildProfileMeshes(profileInput(parts)).entries()){
    const part=parts[i],geometry=new BufferGeometry();
    geometry.setAttribute('position',new BufferAttribute(position,3));
    geometry.setAttribute('normal',new BufferAttribute(normal,3));
    geometry.setAttribute('uv',new BufferAttribute(uv,2));
    geometry.setIndex(new BufferAttribute(indices,1));
    geometry.computeBoundingBox();
    const material=new MeshStandardMaterial({color:part.color,metalness:part.metalness,roughness:part.roughness});
    material.name=part.name;
    const mesh=new Mesh(geometry,material);
    mesh.name=part.name;mesh.position.fromArray(pivot);scene.add(mesh);
  }
  return scene;
}
export function profileFile(parts,name){
  const bytes=buildProfileGlb(profileInput(parts,true));
  return new File([bytes],name.replace(/\.svg$/i,'.glb'),{type:'model/gltf-binary'});
}
