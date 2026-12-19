// Shared with the Rust material packer. Both frames include a status byte at offset 5.
export const pbrStride=15;
export const bandRows=32;
export const validMaterialStride=stride=>stride===6||stride===pbrStride;

// Count decoded bytes, since the HTTP response can be compressed. Callers that
// already have a destination can copy each chunk directly into its final place.
export async function readFrameBytes(stream,length,write,progress){
  const reader=stream.getReader();
  let offset=0,last=-1;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(value.length>length-offset)throw Error('实时贴图尺寸无效');
      write(value,offset);
      offset+=value.length;
      if(progress){
        const step=Math.floor(offset*10/length);
        if(step!==last){last=step;progress(step*10);}
      }
    }
    if(offset!==length)throw Error('实时贴图接收不完整');
  }catch(error){
    await reader.cancel().catch(()=>{});
    throw error;
  }finally{reader.releaseLock();}
}

// A chunk may split a texel or span several bands. Consume the reusable buffer
// synchronously before the next band overwrites it.
export function readMaterialBands(stream,side,stride,consume,progress){
  if(!Number.isSafeInteger(side)||side<=0||side%bandRows||!validMaterialStride(stride))
    throw Error('实时贴图尺寸无效');
  const band=new Uint8Array(side*stride*bandRows);
  let used=0,top=0;
  return readFrameBytes(stream,side*side*stride,chunk=>{
    for(let i=0;i<chunk.length;){
      const count=Math.min(chunk.length-i,band.length-used);
      band.set(chunk.subarray(i,i+count),used);
      i+=count;used+=count;
      if(used===band.length){
        consume(band,top);
        used=0;top+=bandRows;
      }
    }
  },progress);
}

// Each 32-row block owns its storage. Revisions can share unmodified blocks
// without retaining the old frame or exposing writes to pending GPU jobs.
class MaterialPages {
  constructor(pages,edits=[]){
    this.edits=edits;
    this.pages=pages;
    this.pageBytes=pages[0].length;
    this.length=this.pageBytes*pages.length;
  }
  // Limit the extra storage pinned by one reversible transition. Shared
  // pages belong to the current frame and are counted only once.
  retainedBytes(next){
    let bytes=0;
    for(let i=0;i<this.pages.length;i++){
      if(this.pages[i]!==next.pages[i])bytes+=this.pageBytes;
      if(this.edits[i]!==next.edits[i])bytes+=this.edits[i]?.length??0;
    }
    return bytes;
  }
  subarray(start,end){
    const i=Math.floor(start/this.pageBytes),at=start%this.pageBytes;
    if(!this.edits[i]&&end-start<=this.pageBytes-at)return this.pages[i].subarray(at,at+end-start);
    const bytes=new Uint8Array(end-start);
    this.copyTo(bytes,start,end);
    return bytes;
  }
  copyTo(bytes,start,end){
    for(let pos=start;pos<end;){
      const index=Math.floor(pos/this.pageBytes),page=this.pages[index],at=pos%this.pageBytes;
      const count=Math.min(end-pos,this.pageBytes-at);
      bytes.set(page.subarray(at,at+count),pos-start);
      if(this.edits[index])overlay(this.edits[index],bytes.subarray(pos-start),pos,pos+count);
      pos+=count;
    }
  }
}

// AP01 is a sorted list of little-endian u32 texel indices and complete PBR8
// values. Keep at most one override per texel, even after many undo/redo cycles.
const record=4+pbrStride;
const indexAt=(data,i)=>data[i]|data[i+1]<<8|data[i+2]<<16|data[i+3]<<24;

function mergeRecords(old,fresh){
  if(!old)return fresh.slice();
  const out=new Uint8Array(old.length+fresh.length);
  let i=0,j=0,n=0;
  while(i<old.length&&j<fresh.length){
    const a=indexAt(old,i),b=indexAt(fresh,j);
    const from=a<b?old:fresh,at=a<b?i:j;
    for(let k=0;k<record;k++)out[n++]=from[at+k];
    if(a<=b)i+=record;
    if(b<=a)j+=record;
  }
  out.set(old.subarray(i),n);n+=old.length-i;
  out.set(fresh.subarray(j),n);n+=fresh.length-j;
  return n===out.length?out:out.slice(0,n);
}

function overlay(data,bytes,start,end){
  let lo=0,hi=data.length/record;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if((indexAt(data,mid*record)+1)*pbrStride<=start)lo=mid+1;
    else hi=mid;
  }
  for(let i=lo*record;i<data.length;i+=record){
    const at=indexAt(data,i)*pbrStride;
    if(at>=end)break;
    const stop=Math.min(pbrStride,end-at);
    for(let k=Math.max(0,start-at);k<stop;k++)bytes[at-start+k]=data[i+4+k];
  }
}

// AX01 uses the same records as AP01 but each value is the bitwise
// difference from the requested base. Decode into an owned response buffer,
// consulting any earlier sparse edits before the underlying page.
function resolveDifference(base,band,records,changed){
  const page=base.pages[band],edits=base.edits[band];
  let j=0;
  for(let i=0;i<records.length;i+=record){
    const id=indexAt(records,i);
    while(edits&&j<edits.length&&indexAt(edits,j)<id)j+=record;
    const hit=edits&&j<edits.length&&indexAt(edits,j)===id;
    const src=hit?edits:page,offset=hit?j+4:id*pbrStride%base.pageBytes;
    for(let k=0;k<pbrStride;k++){
      changed[k]|=records[i+4+k];
      records[i+4+k]^=src[offset+k];
    }
  }
}

export function applySparseMaterial(base,patch,side,xor=false){
  const invalid=()=>{throw Error('无效的稀疏材质更新');};
  if(!(base instanceof MaterialPages)||base.length!==side*side*pbrStride||patch.length<8||
     indexAt(patch,0)!==(xor?0x31305841:0x31305041)||(patch.length-8)%record||
     indexAt(patch,4)!==(xor?side:(patch.length-8)/record)||
     patch.length>8+(xor?2097152:1048576)*record)invalid();
  const pages=base.pages.slice(),edits=base.edits.slice();
  const rows=new Uint16Array(side*2),bands=[],changed=xor?new Uint8Array(pbrStride):null;
  let prev=-1,begin=8;
  for(let i=8;i<patch.length;i+=record){
    const id=indexAt(patch,i);
    if(id<=prev||id>=side*side)invalid();
    prev=id;
    const row=Math.floor(id/side),x=id%side;
    if(!rows[row*2+1])rows[row*2]=x;
    rows[row*2+1]=x+1;
    const band=Math.floor(row/bandRows);
    if(i+record<patch.length&&indexAt(patch,i+record)<(band+1)*side*bandRows)continue;
    const records=patch.subarray(begin,i+record);
    if(xor)resolveDifference(base,band,records,changed);
    const merged=mergeRecords(edits[band],records);
    bands.push(band);
    // Compact dense pages independently. Old snapshots keep their own data.
    if(merged.length>base.pageBytes/2){
      pages[band]=pages[band].slice();
      overlay(merged,pages[band],band*base.pageBytes,(band+1)*base.pageBytes);
      edits[band]=null;
    }else edits[band]=merged;
    begin=i+record;
  }
  const window={rows,bands};
  if(changed){
    const c=changed;
    window.channels={color:c[0]|c[1]|c[2],scalar:c[3]|c[4]|c[14],normal:c[6]|c[7]|c[8],
      detail:c[9]|c[13],emission:c[10]|c[11]|c[12]};
  }
  return {pixels:new MaterialPages(pages,edits),window};
}

// Used only by the shared 4K material view. Smaller proxies, image documents
// and legacy API callers keep their original contiguous buffers.
export async function readMaterialPages(stream,side,progress){
  if(!Number.isSafeInteger(side)||side<bandRows||side%bandRows)throw Error('实时贴图尺寸无效');
  const pages=[],length=side*bandRows*pbrStride;
  await readFrameBytes(stream,side*side*pbrStride,(chunk,offset)=>{
    for(let i=0;i<chunk.length;){
      const at=(offset+i)%length;
      if(!at)pages.push(new Uint8Array(length));
      const n=Math.min(length-at,chunk.length-i);
      pages.at(-1).set(chunk.subarray(i,i+n),at);
      i+=n;
    }
  },progress);
  return new MaterialPages(pages);
}

// Only apply a complete, validated response. A stale or aborted patch must not
// modify the previous revision, which can still be visible in another editor.
export function applyMaterialWindow(base,patch,box,side){
  const [x,y,w,h,stride]=box;
  if(box.length!==5||!box.every(Number.isSafeInteger)||x<0||y<0||w<1||h<1||x+w>side||y+h>side||
     ![3,pbrStride].includes(stride)||base.length!==side*side*pbrStride||patch.length!==w*h*stride)
    throw Error('无效的材质更新范围');
  const paged=base instanceof MaterialPages;
  const pages=paged?base.pages.slice():[base.slice()];
  const edits=paged?base.edits.slice():null;
  const rows=paged?bandRows:side;
  for(let j=0,at=0;j<h;j++){
    const index=Math.floor((y+j)/rows);
    if(paged&&pages[index]===base.pages[index]){
      pages[index]=new Uint8Array(base.pageBytes);
      base.copyTo(pages[index],index*base.pageBytes,(index+1)*base.pageBytes);
      edits[index]=null;
    }
    const pixels=pages[index];
    let out=(((y+j)%rows)*side+x)*pbrStride;
    if(stride===3){
      for(let i=0;i<w;i++,out+=pbrStride){
        pixels[out+3]=patch[at++];pixels[out+4]=patch[at++];pixels[out+5]=patch[at++];
      }
    }else{
      pixels.set(patch.subarray(at,at+w*stride),out);
      at+=w*stride;
    }
  }
  return paged?new MaterialPages(pages,edits):pages[0];
}
