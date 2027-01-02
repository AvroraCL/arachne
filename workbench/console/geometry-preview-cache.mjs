// The owning mesh worker keeps only its last immutable input. A cache is valid
// for one modifier prefix and one resource profile. Saves always evaluate cold.
export function previewCache(session,bytes,key){
  if(session.graph?.bytes!==bytes||session.graph.key!==key)session.graph={bytes,key,nodes:new Map()};
  const previous=session.graph.nodes,next=new Map();
  const seen=new Set();
  let corners=0,matrices=0;
  return {
    visit({id,position,...params},ports){
      const old=previous.get(id);
      // Forward stepping can resume only when every input, body, timestep
      // and dependency matches. Change the token to invalidate downstream.
      const frame=params.zone==='simulation'?params.frame:undefined;
      if(frame!==undefined)delete params.frame;
      const signature=JSON.stringify([params,[...ports]]);
      const deps=Array.from(ports.values(),p=>next.get(p).token??{});
      const same=old?.token&&old.signature===signature&&deps.every((v,i)=>old.deps[i]===v);
      const entry=same&&frame===old.frame?{...old}:{signature,deps,token:{},frame};
      if(same&&frame>old.frame&&old.result)entry.resume={state:old.result,index:old.info.steps};
      next.set(id,entry);
      return entry;
    },
    keep(entry,g,info){
      delete entry.result;delete entry.info;delete entry.resume;
      if(!g.meshes){
        if(Array.isArray(g))matrices+=g.length;
        if(matrices<=50000){entry.result=g;entry.info={...info};}
        return;
      }
      // Count shared cages only once. Never retain pending chart allocations.
      // When an upstream cage is dropped its identity cannot be shared on
      // the next pass. Invalidate dependants too, including lazy joins.
      if(g.meshes.some(m=>m.atlasPlan)){entry.token=null;return;}
      if(!seen.has(g.meshes)){
        seen.add(g.meshes);
        for(const m of g.meshes)corners+=m.renderIds.length;
      }
      if(!seen.has(g.matrices)){
        seen.add(g.matrices);
        matrices+=g.matrices.length;
      }
      if(corners<=150000&&matrices<=50000){
        entry.result=g;
        entry.info={...info};
      }else entry.token=null;
    },
    commit(){session.graph.nodes=next;}
  };
}
