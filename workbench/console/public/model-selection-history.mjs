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
