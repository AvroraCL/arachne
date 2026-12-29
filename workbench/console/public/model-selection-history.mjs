// UV IDs are single words. Model picks use [mesh, kind, first, second].
// Preserve pick order (including the active element) and only compress
// consecutive IDs when this costs less than retaining the original rows.
export function packSelection(rows,width=1){
  if(!rows?.length)return null;
  const id=width===1?0:2;
  const next=i=>rows[i+id]===rows[i+id-width]+1&&(width===1||
    rows[i]===rows[i-4]&&rows[i+1]===rows[i-3]&&rows[i+3]===rows[i-1]);
  let count=1;
  for(let i=width;i<rows.length;i+=width)if(!next(i))count++;
  if(count*(width+1)>=rows.length)return rows instanceof Uint32Array?rows:Uint32Array.from(rows);
  const runs=new Uint32Array(count*(width+1));
  for(let i=0,at=0;i<rows.length;){
    const start=i;
    for(let k=0;k<width;k++)runs[at++]=rows[i+k];
    do{i+=width;}while(i<rows.length&&next(i));
    runs[at++]=(i-start)/width;
  }
  return {runs,width,length:rows.length};
}

export function unpackSelection(snapshot){
  if(!snapshot?.runs)return snapshot;
  const {runs,width,length}=snapshot,rows=new Uint32Array(length);
  for(let i=0,at=0;i<runs.length;i+=width+1){
    for(let n=0;n<runs[i+width];n++){
      if(width===1)rows[at++]=runs[i]+n;
      else{
        rows[at++]=runs[i];rows[at++]=runs[i+1];
        rows[at++]=runs[i+2]+n;rows[at++]=runs[i+3];
      }
    }
  }
  return rows;
}

// A hidden edit owner may have stored several kinds of picks. On return,
// keep only kinds that are still enabled, regardless of which kind was
// active when the owner left. Never compact a cached sparse array in place.
export function unpackEditSelection(snapshot,modes){
  if(!snapshot)return null;
  const keep=[modes.has('vertex'),modes.has('edge'),modes.has('face'),modes.has('face')];
  const rows=snapshot.runs??snapshot,stride=snapshot.runs?5:4;
  let length=0,words=0;
  for(let i=0;i<rows.length;i+=stride){
    if(!keep[rows[i+1]])continue;
    words+=stride;length+=stride===5?rows[i+4]*4:4;
  }
  if(!length)return null;
  if(words===rows.length)return unpackSelection(snapshot);
  const filtered=new Uint32Array(words);
  for(let i=0,at=0;i<rows.length;i+=stride){
    if(!keep[rows[i+1]])continue;
    for(let k=0;k<stride;k++)filtered[at++]=rows[i+k];
  }
  return stride===5?unpackSelection({runs:filtered,width:4,length}):filtered;
}

// Temporary visibility is independent of Edit mode membership. Keep actual
// object references only for this session. A selection lock discards membership.
export function updateHiddenEditOwners(hidden,selected,selectable,visible){
  let removed=false;
  const shown=[];
  for(const node of hidden){
    if(!selectable(node))hidden.delete(node);
    else if(visible(node)){hidden.delete(node);shown.push(node);}
  }
  for(const node of selected){
    if(selectable(node)&&!visible(node)){hidden.add(node);removed=true;}
  }
  return {removed,shown};
}

// Component edits may change primitive counts while leaving the object
// hierarchy intact. Only those edits may carry over object-level IDs.
export function sameEditOwners(before,after){
  return before.length===after.length&&before.every(({id,label,parentId},i)=>
    id===after[i].id&&label===after[i].label&&parentId===after[i].parentId);
}

// Rebuilding a different owner's material slots can shift global mesh indices.
// Match local primitive order and all topology IDs before moving any picks.
export function remapPeerSelection(snapshot,before,after){
  if(!snapshot||!before.length||before.length!==after.length)return null;
  const same=(a,b)=>a===b||a!=null&&a.length===b?.length&&a.every((v,i)=>v===b[i]);
  const index=new Map();
  for(let i=0;i<before.length;i++){
    const part=before[i],next=after[i];
    if(!part.vertices||!part.polygons||!same(part.vertices,next.vertices)||
      !same(part.polygons,next.polygons)||!same(part.indices,next.indices))return null;
    index.set(part.mesh,next.mesh);
  }
  const rows=snapshot.runs??snapshot,stride=snapshot.runs?5:4;
  let result=rows;
  for(let i=0;i<rows.length;i+=stride){
    const next=index.get(rows[i]);
    if(next==null)return null;
    if(next===rows[i])continue;
    if(result===rows)result=rows.slice();
    result[i]=next;
  }
  return snapshot.runs?{...snapshot,runs:result}:result;
}

// A confirmed UV write may split or reorder vertex rows. Triangle corners,
// including the first occurrence of each vertex, stay in authored order.
// Keep only picked corner numbers, never the original geometry buffers.
export function uvEditPicks(snapshot,meshes,toCorners){
  if(!snapshot)return snapshot;
  const packed=snapshot.runs??snapshot,stride=snapshot.runs?5:4;
  let rows;
  for(let i=1;i<packed.length;i+=stride){
    if(packed[i]<2){rows=unpackSelection(snapshot);break;}
  }
  if(!rows)return snapshot; // Face and triangle picks are already stable.
  if(rows===snapshot)rows=rows.slice();
  const first=new Map();
  for(let i=0;i<rows.length;i+=4){
    const index=rows[i],kind=rows[i+1];
    if(kind>=2)continue;
    const geometry=meshes[index]?.geometry;
    if(!geometry)return null;
    const indices=geometry.index?.array;
    if(!indices||meshes[index].userData?.wire)continue;
    let map=indices;
    if(toCorners){
      map=first.get(index);
      if(!map){
        map=new Uint32Array(geometry.attributes.position.count).fill(0xffffffff);
        for(let j=indices.length-1;j>=0;j--)map[indices[j]]=j;
        first.set(index,map);
      }
    }
    for(let j=i+2;j<=i+2+kind;j++){
      const id=map[rows[j]];
      if(id==null||id===0xffffffff)return null;
      rows[j]=id;
    }
  }
  return packSelection(rows,4);
}
