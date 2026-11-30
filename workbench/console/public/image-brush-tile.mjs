import {decodeComponent,encodeComponent} from './image-display-rgb.mjs';
import {compositeBrushTile,decodeBrushImage,decodeBrushTile,moveKernelReady,prepareMoveKernel} from './image-move-kernel.mjs';

// Only the pixels below the brush are mutable here. The compositor supplies the
// saved layer, its mask and the composites on either side in linear premultiplied RGBA.
const side=512,area=side*side,grid=4096;
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const curves=new Map();
function colorCurve(space){
  if(!curves.has(space))curves.set(space,{
    linear:Float32Array.from({length:256},(_,i)=>space==='linear'?i/255:decodeComponent(i/255,space)),
    byte:Uint8ClampedArray.from({length:65536},(_,i)=>255*(space==='linear'?i/65535:encodeComponent(i/65535,space)))
  });
  return curves.get(space);
}

function featherBox(radius){
  const variance=radius*radius/3,half=Math.floor((Math.sqrt(1+12*variance)-1)/2);
  return [half,clamp((2*half+1)*(variance-half*(half+1)/3)/(2*((half+1)**2-variance)),0,1)];
}

export function renderBrushTile(tile,edits,state,images,commit=false,clipToTile=false){
  const {layer,space,inspect}=state;
  if(inspect&&!layer.maskEnabled||edits.some(e=>e?.target==='mask')&&!layer.maskEnabled)return;
  let l=grid,t=grid,r=0,b=0;
  const maskEdit=edits.some(edit=>edit.target==='mask'),feather=maskEdit?layer.maskFeather??0:0;
  const [half,edge]=featherBox(feather);
  for(const edit of edits){
    const s=edit?.stroke;
    if(edit?.action!=='stroke'||edit.layerId!==layer.id||!s?.stamps?.length||s.flow===undefined||s.clone||s.rect||s.maskSpace||s.maskWarpIndex||s.coverage||s.regions||s.polygon||s.feather||
       (s.tip?.tipAsset&&!images.get('tip:'+s.tip.tipAsset))||(s.tip?.textureAsset&&s.tip.grain&&!images.get('texture:'+s.tip.textureAsset)))return;
    const reach=grid*s.radius*((s.tip?.tipAsset?Math.SQRT2:1)+(s.tip?.scatter??0))+1+(feather?3*(half+1):0);
    for(const [u,v] of s.stamps){l=Math.min(l,u*grid-reach);r=Math.max(r,u*grid+reach);t=Math.min(t,v*grid-reach);b=Math.max(b,v*grid+reach);}
  }
  l=Math.max(0,Math.floor(l));r=Math.min(grid,Math.ceil(r));t=Math.max(0,Math.floor(t));b=Math.min(grid,Math.ceil(b));
  let left=l,top=t,right=r,bottom=b;
  if(clipToTile){
    // A preview can draw the interior for which all blur samples are known.
    // Advancing a saved tile requires correct mask values at every edge.
    if(commit&&feather&&(l<tile.x||t<tile.y||r>tile.x+side||b>tile.y+side))return;
    const halo=feather?3*(half+1):0;
    if(l<tile.x){l=tile.x;left=l+halo;}
    if(t<tile.y){t=tile.y;top=t+halo;}
    if(r>tile.x+side){r=tile.x+side;right=r-halo;}
    if(b>tile.y+side){b=tile.y+side;bottom=b-halo;}
    if(left>=right||top>=bottom)return commit?true:null;
  }
  const w=r-l,h=b-t;
  if(w<=0||h<=0||l<tile.x||t<tile.y||r>tile.x+side||b>tile.y+side)return;
  const box=[l,t,w,h];
  const curve=colorCurve(space);
  const inks=edits.map(({stroke:s})=>{
    const rgb=s.color?.slice(1).match(/../g).map(v=>curve.linear[parseInt(v,16)]);
    if(rgb&&space.startsWith('gray-'))rgb.fill(.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]);
    return rgb;
  });
  return compositeBrushTile(tile,edits,state,box,[left,top,right,bottom],images,inks,curve,
    maskEdit,feather,half,edge,commit);
}

export function createBrushTiles(read){
  const images=new Map();
  let tile=null,previous=null,key='',loading=null,point=null,flat=null,disposed=false;
  if(typeof window!=='undefined'&&!moveKernelReady())
    void prepareMoveKernel().then(()=>{if(!disposed&&moveKernelReady())prepare();});
  function loadImage(state,id,isTip){
    const assetKey=(isTip?'tip:':'texture:')+id;
    if(images.has(assetKey))return;
    images.set(assetKey,null);
    const img=new Image();
    img.onload=()=>{
      const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
      const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
      const rgba=ctx.getImageData(0,0,c.width,c.height).data,data=decodeBrushImage(rgba,isTip,isTip);
      if(data&&images.has(assetKey))images.set(assetKey,{data,w:c.width,h:c.height});
      else images.delete(assetKey);
    };
    img.onerror=()=>images.delete(assetKey);
    img.src='/api/projects/'+state.id+'/paint/assets/'+id;
  }
  function prepare(uv,drawing=false){
    // Start preparing the next patch while the tip is still on the current one.
    if(uv){
      const dx=point?uv[0]-point[0]:0,dy=point?uv[1]-point[1]:0;
      point=uv;
      const distance=Math.hypot(dx,dy);
      if(drawing&&distance)uv=uv.map((value,i)=>value+[dx,dy][i]/distance*Math.min(side/4/grid,distance*6));
    }
    if(!moveKernelReady())return;
    const state=read();
    if(!state){loading?.abort();tile=null;previous=null;flat=null;key='';return;}
    const {layer}=state;
    for(const [id,isTip] of [[state.tip,true],[state.texture,false]])if(id)loadImage(state,id,isTip);
    if(!layer?.visible||!layer.opacity||layer.blend!=='normal')return;
    const pointIn=uv??point??state.center;
    const [x,y]=pointIn.map(v=>clamp(Math.round((v*grid-side/2)/64)*64,0,grid-side));
    const identity=[state.id,state.doc,state.revision,layer.id].join('/');
    const layerKey=[state.id,state.doc,layer.id].join('/');
    const frame=state.flatFrame,source=frame?.request;
    if(state.flatFrame===undefined||flat?.layerKey!==layerKey)flat=null;
    if(source?.size===grid&&!source.operation&&source.id===state.id&&source.revision===state.revision&&
       source.documentId===state.doc&&!source.inspectMask&&flat?.frame!==frame)
      flat={layerKey,frame,revision:source.revision,edits:[]};
    if(previous?.key===identity&&Math.abs(previous.x-x)<side/4&&Math.abs(previous.y-y)<side/4)[tile,previous]=[previous,tile];
    if(tile?.key===identity&&Math.abs(tile.x-x)<side/4&&Math.abs(tile.y-y)<side/4)return;
    if(key===identity&&loading&&Math.abs(loading.x-x)<side/2&&Math.abs(loading.y-y)<side/2)return;
    loading?.abort();
    key=identity;
    if(state.empty){
      previous=tile?.key===identity?tile:null;tile={key,x,y,active:new Float32Array(area*4)};
      if(layer.maskEnabled){
        tile.raw=new Float32Array(area).fill(layer.maskBase??1);
        if(layer.maskFeather)tile.soft=tile.raw.slice();
      }
      return;
    }
    if(flat?.revision===state.revision){
      const active=decodeBrushTile(flat.frame.pixels,grid,x,y,side,side,colorCurve(state.space));
      const candidate={key,x,y,active};
      if(active&&flat.edits.every(edit=>renderBrushTile(candidate,[edit],state,images,true,true))){
        previous=tile?.key===identity?tile:null;tile=candidate;return;
      }
      flat=null;

    }
    const controller=new AbortController();Object.assign(controller,{x,y});loading=controller;
    fetch('/api/projects/'+state.id+'/paint/image-live',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision:state.revision,documentId:state.doc,resolution:256,brushTile:{layerId:layer.id,window:[x,y,side]}})})
      .then(async response=>{
        if(response.status===204)return;
        if(!response.ok||response.headers.get('X-Paint-Brush-Tile')!=='1'){
          controller.abort();return;
        }
        const buffer=await response.arrayBuffer();
        if(controller.signal.aborted)return;
        if(!buffer.byteLength){tile={key,x,y};return;}
        const flags=new DataView(buffer).getUint32(0,true);
        let offset=4;
        function plane(channels){const v=new Float32Array(buffer,offset,area*channels);offset+=v.byteLength;return v;}
        previous=tile?.key===identity?tile:null;
        tile={key:identity,x,y,active:plane(4),below:flags&1?plane(4):null,above:flags&2?plane(4):null,raw:flags&4?plane(1):null,soft:flags&8?plane(1):null};
      }).catch(error=>{if(!controller.signal.aborted)console.warn('无法预备局部笔刷像素',error);})
      .finally(()=>{if(loading===controller)loading=null;});
  }
  return {prepare,advance(edit){
    const state=read();
    if(!edit||!state)return;
    const layerKey=[state.id,state.doc,state.layer.id].join('/');
    if(state.flatFrame!==undefined&&flat?.layerKey===layerKey&&flat.revision===state.revision-1){
      flat.edits.push(edit);flat.revision=state.revision;
    }
    const old=[state.id,state.doc,state.revision-1,state.layer.id].join('/');
    for(const candidate of [tile,previous]){
      if(candidate?.active&&candidate.key===old&&renderBrushTile(candidate,[edit],state,images,true,true))
        candidate.key=[state.id,state.doc,state.revision,state.layer.id].join('/');
    }
  },render(edits){
    if(!moveKernelReady())return;
    const state=read();
    if(!state)return;
    for(const edit of edits){
      const tip=edit?.stroke?.tip;
      if(tip?.tipAsset)loadImage(state,tip.tipAsset,true);
      if(tip?.textureAsset)loadImage(state,tip.textureAsset,false);
    }
    const identity=[state.id,state.doc,state.revision,state.layer?.id].join('/');
    for(const candidate of [tile,previous]){
      if(candidate?.active&&candidate.key===identity){
        const patch=renderBrushTile(candidate,edits,state,images);
        if(patch)return {...patch,empty:state.empty};
      }
    }
    // A prefetched tile can land ahead of the brush; still use the previous
    // tile's valid pixels until the full patch for the new location is ready.
    for(const candidate of [tile,previous]){
      if(candidate?.active&&candidate.key===identity){
        const patch=renderBrushTile(candidate,edits,state,images,false,true);
        if(patch)return {...patch,empty:state.empty};
      }
    }
  },dispose(){disposed=true;loading?.abort();images.clear();tile=null;previous=null;flat=null;}};
}
