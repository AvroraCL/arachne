// The path tracer reads texture matrices, not raster onBeforeCompile hooks.
// Reuse the pager's decoded overview and retain only active material variants.
import * as THREE from 'three';
import {traceMaterialRevisions} from './trace-material-state.mjs';
import {attributeVersion} from './trace-geometry-state.mjs';

const pages=new WeakMap();
export function tracePages(material,page){
  if(page?.tiles.length)pages.set(material,page);
  else pages.delete(material);
}
const maps={color:'map',metallic:'metalnessMap',roughness:'roughnessMap',emission:'emissiveMap',normal:'normalMap',alpha:'alphaMap'};
function baseImage(texture){
  const image=texture?.image;
  if(!image?.data)return image;
  if(!(image.data instanceof Uint8Array))return;
  const {width,height,data}=image,stride=data.length/width/height;
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d'),rgba=ctx.createImageData(width,height);
  for(let i=0,j=0;i<data.length;i+=stride,j+=4){
    for(let k=0;k<3;k++)rgba.data[j+k]=data[i+(stride>k?k:0)];
    rgba.data[j+3]=255;
  }
  ctx.putImageData(rgba,0,0);
  return canvas;
}
function variant(source,page,cols,rows){
  const material=source.clone(),textures=[];
  const side=Math.min(page.cell,Math.floor(2048/Math.max(cols,rows)));
  for(const channel of new Set(page.pages.map(p=>p.channel))){
    if(!Object.hasOwn(maps,channel))continue;
    const key=maps[channel],canvas=document.createElement('canvas');
    canvas.width=cols*side;canvas.height=rows*side;
    const ctx=canvas.getContext('2d'),base=baseImage(source[key]);
    const value=channel==='color'?source.color:channel==='emission'?source.emissive:null;
    const scalar=channel==='roughness'?'roughness':channel==='metallic'?'metalness':channel==='alpha'?'opacity':'';
    const code=Math.round((source[scalar]??1)*255);
    ctx.fillStyle=value?.getStyle()??(channel==='normal'?'#8080ff':'rgb('+code+','+code+','+code+')');
    ctx.fillRect(0,0,canvas.width,canvas.height);
    if(base)for(let i=0;i<cols;i++)for(let j=0;j<rows;j++)ctx.drawImage(base,i*side,j*side,side,side);
    page.pages.forEach((tile,i)=>{
      if(tile.channel!==channel)return;
      const n=tile.number-1001;
      ctx.drawImage(page.atlas.image,i%page.cols*page.cell,Math.floor(i/page.cols)*page.cell,page.cell,page.cell,
        n%10*side,(rows-1-Math.floor(n/10))*side,side,side);
    });
    const map=new THREE.CanvasTexture(canvas);
    textures.push(map);
    map.flipY=false;map.repeat.set(1/cols,1/rows);map.offset.y=1-1/rows;
    if(value)map.colorSpace=THREE.SRGBColorSpace;
    material[key]=map;
    if(scalar)material[scalar]=1;
    if(channel==='color')material.color.set(0xffffff);
    if(channel==='emission')material.emissive.set(0xffffff);
  }
  return {material,dispose(){for(const t of textures)t.dispose();material.dispose();}};
}
export function traceTileCache(){
  const variants=new Map(),bounds=new WeakMap();
  const revision=traceMaterialRevisions();
  function resolve(source,geometry){
    const page=pages.get(source),uv=geometry.attributes.uv;
    if(!page||!uv)return source;
    let grid=bounds.get(uv);
    if(!grid||grid.version!==attributeVersion(uv)){
      grid={cols:1,rows:1,version:attributeVersion(uv)};
      for(let i=0;i<uv.count;i++){
        grid.cols=Math.min(10,Math.max(grid.cols,Math.ceil(uv.getX(i)-1e-6)));
        grid.rows=Math.min(100,Math.max(grid.rows,Math.ceil(1-uv.getY(i)-1e-6)));
      }
      bounds.set(uv,grid);
    }
    const {cols,rows}=grid;
    const key=[source.id,cols,rows].join('/');
    const stamp=[page.atlas.id,page.atlas.version,revision(source)].join('/');
    let item=variants.get(key);
    if(item?.stamp!==stamp){
      item?.dispose();
      item={...variant(source,page,cols,rows),stamp};
      variants.set(key,item);
    }
    item.used=true;
    return item.material;
  }
  return {resolve,prune(all=false){
    for(const [key,v] of variants){
      if(all||!v.used){v.dispose();variants.delete(key);}
      else v.used=false;
    }
  }};
}
