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
  constructor(pages){
    this.pages=pages;
    this.pageBytes=pages[0].length;
    this.length=this.pageBytes*pages.length;
  }
  subarray(start,end){
    const i=Math.floor(start/this.pageBytes),at=start%this.pageBytes;
    if(end-start<=this.pageBytes-at)return this.pages[i].subarray(at,at+end-start);
    const bytes=new Uint8Array(end-start);
    this.copyTo(bytes,start,end);
    return bytes;
  }
  copyTo(bytes,start,end){
    for(let pos=start;pos<end;){
      const page=this.pages[Math.floor(pos/this.pageBytes)],at=pos%this.pageBytes;
      const count=Math.min(end-pos,this.pageBytes-at);
      bytes.set(page.subarray(at,at+count),pos-start);
      pos+=count;
    }
  }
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
  const rows=paged?bandRows:side;
  for(let j=0,at=0;j<h;j++){
    const index=Math.floor((y+j)/rows);
    if(paged&&pages[index]===base.pages[index])pages[index]=pages[index].slice();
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
  return paged?new MaterialPages(pages):pages[0];
}
