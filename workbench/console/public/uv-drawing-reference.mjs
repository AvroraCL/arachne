// Only a local change detector for the drawing guide. Store no mesh, image,
// object names, source file paths, triangle lists or revision history.
export function boardUVReference(doc,{slot,set,page},wire){
  const {files,reviewSource,uvSha256}=doc.source;
  const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/i.test(x)?x:undefined;
  return {v:1,slot,set,page,model:digest(files?.[reviewSource]),uv:digest(uvSha256),wire};
}

// The source fingerprint alone is too broad: assigning another material,
// moving a different tile, or adding a UV channel can change the model. Hash
// only this tile's wire in stable edge order (not its contour display mode).
// Bound scratch storage even on large sheets. Never serialize the whole mesh.
export async function wireSignature(mesh,lines,signal){
  if(!lines?.length||!globalThis.crypto?.subtle)return;
  const chunk=4096,fields=6;
  const block=new Float64Array(4+fields*Math.min(lines.length,chunk));
  let previous;
  for(let start=0;start<lines.length;start+=chunk){
    signal?.throwIfAborted();
    if(previous)new Uint8Array(block.buffer,0,32).set(new Uint8Array(previous));
    let n=4;
    for(let i=start;i<Math.min(lines.length,start+chunk);i++){
      const {ids:[a,b],boundary}=lines[i];
      block[n++]=mesh.nodes[a];
      block[n++]=boundary?1:0;
      block[n++]=mesh.points[a][0];block[n++]=mesh.points[a][1];
      block[n++]=mesh.points[b][0];block[n++]=mesh.points[b][1];
    }
    previous=await crypto.subtle.digest('SHA-256',block.subarray(0,n));
    signal?.throwIfAborted();
  }
  return Array.from(new Uint8Array(previous),b=>b.toString(16).padStart(2,'0')).join('');
}

export function referenceState(anchor,now){
  if(anchor?.v!==1)return '';
  if(anchor.slot===now.slot&&anchor.set===now.set&&anchor.page===now.page&&anchor.wire&&now.wire)
    return anchor.wire===now.wire?'same':'changed';
  if(anchor.model&&anchor.model!==now.model||anchor.uv&&anchor.uv!==now.uv)return 'unverified';
  return '';
}

export function referenceWarning(anchor,now,target){
  const state=referenceState(anchor,now);
  const notes=[];
  if(state==='changed')notes.push('画板基准与当前 UV 布局不同。请先核对图层和已存选区的位置。');
  if(state==='unverified')notes.push('模型已更新，尚未核对画板的 UV 基准。请先查看当前 UV 线稿。');
  const planned=anchor?.v===1?anchor:now;
  const mismatch=ref=>ref.slot!==target||ref.page!==1001||ref.set!==0;
  if(mismatch(planned)||mismatch(now)){
    const ref=mismatch(planned)?planned:now;
    notes.push('画板参考为 '+ref.slot+' UV '+(ref.set+1)+' / '+ref.page+'。应用至材质会绑定到 '+target+
      ' 的共享涂装通道（UV 1），不会单独替换此瓦片。');
  }
  return notes.length?notes.join('\n')+'是否继续？':'';
}
