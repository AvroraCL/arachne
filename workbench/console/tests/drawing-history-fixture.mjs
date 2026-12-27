// Deterministic high-entropy trails compacted by the production brush codec.
export const points=2000;
export function packedBrushes(count){
  const documentId='history8k',layerId='ink';
  const op=(action,fields)=>({op:'image',documentId,action,...fields});
  let seed=2525;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  const stroke=i=>op('stroke',{layerId,target:'pixels',stroke:{
    uv:true,opacity:.81,flow:.36,spacing:.18,hardness:.78,radius:4/8192,color:'#ef6b41',erase:false,
    stamps:Array.from({length:points},(_,j)=>[(j+rand())/points,.42+.13*(i+rand())/count])
  }});
  return [
    op('create',{patch:{name:'8K history',width:8192,height:2048,bitDepth:16}}),
    op('addLayer',{kind:'pixel',layerId}),
    ...Array.from({length:count},(_,i)=>stroke(i))
  ];
}
