// The path tracer deduplicates materials by texture source. An identity proxy
// gives each paged channel its own index while the original map, transform and
// shared overview remain owned by the raster viewport.
import * as THREE from 'three';

const channels=new WeakMap();
const stride=1002;
export function tracePageMap(source,page,channel,factor){
  const neutral=channel==='normal'?[128,128,255,255]:[255,255,255,255];
  const proxy=new THREE.DataTexture(new Uint8Array(neutral),1,1);
  proxy.needsUpdate=true;
  channels.set(proxy,{source,page,channel,factor});
  return proxy;
}

function writeCell(data,index,layer,offset,extent,cols,id,srgb){
  const [width,height]=layer,[x,y,z]=offset,[w,h]=extent;
  // Round the two edges of each cell separately if device pressure shrinks
  // the entire sheet. Never read across an adjacent cell while filtering.
  function bounds(n,side){
    const start=Math.min(side-1,Math.round(n*side/cols));
    return [start,Math.max(1,Math.round((n+1)*side/cols)-start)];
  }
  const [u,cw]=bounds(id%cols,width),[v,ch]=bounds(Math.floor(id/cols),height);
  data.set([x+u+4*w,y+v+z*h,cw,srgb?-ch:ch],index);
}

export function tracePageTable(material){
  let table=null;
  function dispose(){
    if(!table)return;
    table.dispose();table=null;
    delete material.uniforms.arachneUdimPages;
    material.setDefine('ARACHNE_UDIM_PAGES',null);
  }
  // All extra sheets come after the original slots so material IDs never
  // change. An unpaged scene keeps the original upload and shader.
  function expand(input){
    if(!input.some(t=>channels.has(t))){
      dispose();
      return null;
    }
    const textures=[],sheets=new Map(),rows=[];
    for(const [i,t] of input.entries()){
      const binding=channels.get(t);
      if(binding){
        rows.push({...binding,index:i});
        const sheet=binding.page.atlas;
        if(!sheets.has(sheet))sheets.set(sheet,input.length+sheets.size);
      }
      textures.push(binding?.source??t);
    }
    textures.push(...sheets.keys());
    // An auxiliary row locates height in the same packed sheet. There is no
    // extra texture upload and original material texture IDs stay fixed.
    let height=rows.length;
    for(const row of rows){
      if(row.channel==='normal'&&row.page.pages.some(t=>t.channel==='height'))row.heightRow=height++;
    }
    function bind(plan,rects){
      if(!table||table.image.height!==height){
        table?.dispose();
        table=new THREE.DataTexture(new Float32Array(height*stride*4),stride,height,
          THREE.RGBAFormat,THREE.FloatType);
        material.uniforms.arachneUdimPages={value:table};
        material.setDefine('ARACHNE_UDIM_PAGES',1);
      }
      const data=table.image.data;
      data.fill(0);
      for(const [row,{page,channel,index,source,factor,heightRow}] of rows.entries()){
        const offset=row*stride*4,slot=sheets.get(page.atlas);
        const srgb=channel==='color'||channel==='emission';
        const {layers,offsets,atlas}=plan;
        for(const [i,tile] of page.pages.entries()){
          const target=tile.channel===channel?row:tile.channel==='height'?heightRow:null;
          if(target==null||tile.number<1001||tile.number>1999)continue;
          writeCell(data,(target*stride+tile.number-1001)*4,layers[slot],offsets[slot],atlas,page.cols,tile.index??i,srgb);
        }
        data.set(factor,offset+999*4);
        if(heightRow!=null)data[offset+999*4+2]=heightRow+1; // 1 means no height row.
        if(source?.matrixAutoUpdate)source.updateMatrix();
        const e=source?.matrix.elements;
        data.set(e?[e[0],e[3],e[6],0,e[1],e[4],e[7],0]:[1,0,0,0,0,1,0,0],offset+1000*4);
        // Addressing modes use values 0..8. Higher digits select a UDIM row.
        rects[index*4]+=9*(row+1)*atlas[0];
      }
      table.needsUpdate=true;
    }
    return {textures,bind};
  }
  return {expand,dispose};
}
