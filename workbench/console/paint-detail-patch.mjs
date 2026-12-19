import {createHash} from 'node:crypto';

// Only pointwise fills can prove that edits are confined to a mask rectangle.
// A new layer feature is ineligible until its dependency rules are known.
const plain=new Set(('name visible opacity blend channels values x y scale rotation mask kind id maskEnabled maskBase maskStrokes').split(' '));
const side=4096;
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

function windowFor(layer){
  if(!Array.isArray(layer.maskStrokes))return;
  const [stroke,...more]=layer.maskStrokes;
  if(!layer.maskEnabled||layer.mask||layer.maskBase!==0||!stroke?.uv||more.length||
     Object.keys(stroke).some(k=>!['uv','rect','value','opacity'].includes(k))||
     !Array.isArray(stroke.rect)||stroke.rect.length!==4||!stroke.rect.every(Number.isFinite))return;
  // Match selection_pixel_bounds at pixel centers. finish_live flips rows for HTTP.
  const [x,y,right,end]=stroke.rect.map(t=>Math.max(0,Math.min(side,Math.ceil(t*side-.5))));
  if(x>=right||y>=end||end-y>=side*.75)return;
  const scalar=layer.channels?.color===false&&Object.entries(layer.channels).every(([k,v])=>!v||k==='roughness'||k==='metallic');
  return {rect:stroke.rect,window:[x,y,right-x,end-y,scalar?3:15]};
}

export function createPatchHistory(){
  // Store digests only, never another 240 MiB frame or a project object.
  const history=new Map();
  return (config,base,tool,sparse=false,key)=>{
    const {revision,paint,...rest}=config;
    const filtered=paint?.layers?.some(l=>l.layerEffects?.length||l.maskEffects?.length);
    if(!paint||config.inspectMask||config.isolatedLayer||config.directCoverage||
       paint.uvTransfers?.length||config.modelFingerprint||config.materialPlan||
       Object.keys(config.fillMaterialPlans??{}).length||!paint.layers?.length||
       paint.layers.length>1024||paint.layers.some(l=>l.kind!=='fill'||Object.keys(l).some(k=>!plain.has(k)&&
         !(filtered&&['layerEffects','maskEffects'].includes(k)&&Array.isArray(l[k])&&l[k].every(e=>e.kind==='blur')))))return {};
    const changes=[],layers=paint.layers.map(({visible,opacity,values,maskEffects,layerEffects,...fixed})=>{
      changes.push(digest([visible,opacity,values,maskEffects,layerEffects]));
      return fixed;
    });
    const shape=digest([tool,rest,{...paint,layers}]);
    const token=digest([shape,changes]);
    const previous=history.get(base);
    // The same immutable UV mask must bound both revisions. Include every
    // filter in the chain, even disabled ones, to cover visibility changes.
    const halo=layers.reduce((sum,_,i)=>{
      const layer=paint.layers[i];
      return sum+[...layer.maskEffects??[],...layer.layerEffects??[]]
        .reduce((n,e)=>n+4*(Number.isInteger(e.radius)&&e.radius>=1&&e.radius<=12?e.radius:12),0);
    },1);
    history.set(token,{shape,changes,key,filtered,halo});
    if(history.size>12)history.delete(history.keys().next().value);
    if(!previous||previous.shape!==shape)return {token};
    let index=-1;
    for(let i=0;i<changes.length;i++)if(previous.changes[i]!==changes[i]){
      if(index>=0)return {token};
      index=i;
    }
    if(index<0)return {token};
    const layer=paint.layers[index];
    // A filtered layer (including a neighbour) invalidates the pointwise
    // proof. Only compare against a known full frame of this exact stack.
    if(filtered||previous.filtered){
      if(!sparse||!previous.key||!layer.maskEnabled||typeof layer.mask!=='string')return {token};
      const patch={xor:true,baseKey:previous.key};
      const reach=Math.max(halo,previous.halo);
      // A neighbour with its own blur can change UV diagnostic flags when
      // the active halo changes the tile grid, even outside this layer.
      const isolated=paint.layers.every((l,i)=>i===index||(!l.maskEffects?.length&&!l.layerEffects?.length));
      if(isolated&&!layer.maskStrokes?.length&&reach<side/4)patch.bandMask=[index,reach];
      return {token,patch};
    }
    if(sparse&&layer.maskEnabled&&typeof layer.mask==='string'&&!layer.maskStrokes?.length)
      return {token,patch:{maskIndex:index}};
    return {token,patch:windowFor(layer)};
  };
}
