// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
// Flat ZIP writer with streamed verification. Game exports additionally enforce BLK references.
import {verifyReferences} from './chromove-wt-plan.mjs';
const url=new URL('./chromove-dds.wasm',import.meta.url);
const binary=url.protocol==='file:'?await (await import('node:fs/promises')).readFile(url):
  await fetch(url).then(r=>{if(!r.ok)throw Error('无法载入 DDS 编码器');return r.arrayBuffer();});
const module=await WebAssembly.compile(binary);
export const encoder=new WebAssembly.Instance(module).exports;
const band=256*1024;

// The DDS plane already lives in wasm. Capture its offset before allocating
// scratch memory, as memory.grow may detach any JS view into the plane.
function bands(bytes,visit){
  const n=bytes.length,local=bytes.buffer===encoder.memory.buffer;
  const base=local?bytes.byteOffset:encoder.zip_input();
  for(let i=0;i<n||i===0;i+=band){
    const len=Math.min(n-i,band);
    if(!local)new Uint8Array(encoder.memory.buffer,base,len).set(bytes.subarray(i,i+len));
    visit(local?base+i:base,len,i+len===n);
  }
}
export function crc(bytes){
  let sum=0;
  bands(bytes,(ptr,n)=>{sum=encoder.zip_crc(sum,ptr,n);});
  return sum>>>0;
}
function deflate(bytes){
  const chunks=[],size=bytes.length;
  const local=bytes.buffer===encoder.memory.buffer,ptr=bytes.byteOffset;
  encoder.zip_start(false,size);
  let sum;
  try{
    bands(local?new Uint8Array(encoder.memory.buffer,ptr,size):bytes,(offset,len,last)=>{
      if(!encoder.zip_push(offset,len,last))throw Error('ZIP 压缩失败');
      const reply=encoder.zip_output(),length=Number(reply>>32n);
      if(length)chunks.push(new Uint8Array(encoder.memory.buffer,Number(reply&0xffffffffn),length).slice());
    });
  }finally{sum=encoder.zip_close()>>>0;}
  return {packed:new Blob(chunks),sum,size};
}
export function gameArchive(plan){
  const zip=checkedArchive([...plan.files,plan.name+'.blk']);
  return {add:zip.add,async finish(){
    verifyReferences(plan);
    await zip.add(plan.name+'.blk',new TextEncoder().encode(plan.blk));
    return zip.finish();
  }};
}
export function checkedArchive(expected){
  const local=[],central=[];
  let offset=0,length=0,index=0;
  async function add(name,bytes){
    if(index>=expected.length||name!==expected[index])throw Error('文件与导出列表引用不一致');
    index++;
    if(bytes.length>0xffffffff||index>65535)throw Error('ZIP 文件过大');
    const filename=new TextEncoder().encode(name);
    if(!filename.length||filename.length>65535)throw Error('ZIP 文件名长度无效');
    const {packed,sum,size}=deflate(bytes);
    if(offset+packed.size+length+filename.length*2+128>0xffffffff)throw Error('合并包超过 4 GiB，请分批导出');
    const header=new Uint8Array(30+filename.length),v=new DataView(header.buffer);
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,2048,true);v.setUint16(8,8,true);v.setUint16(12,33,true);
    v.setUint32(14,sum,true);v.setUint32(18,packed.size,true);v.setUint32(22,size,true);
    v.setUint16(26,filename.length,true);header.set(filename,30);
    const entry=new Uint8Array(46+filename.length),c=new DataView(entry.buffer);
    c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);entry.set(header.subarray(4,30),6);
    c.setUint32(42,offset,true);entry.set(filename,46);
    local.push(header,packed);central.push(entry);offset+=header.length+packed.size;length+=entry.length;
  }
  return {add,async finish(){
    if(index!==expected.length)throw Error('未写完全部文件');
    const end=new Uint8Array(22),v=new DataView(end.buffer);
    v.setUint32(0,0x06054b50,true);v.setUint16(8,index,true);v.setUint16(10,index,true);
    v.setUint32(12,length,true);v.setUint32(16,offset,true);
    const file=new Blob([...local,...central,end],{type:'application/zip'});
    await verifyArchive(file,expected);
    return file;
  }};
}


// Re-open the completed ZIP. Check central and local headers, then inflate one
// stream at a time to avoid retaining another uncompressed 4K set in memory.
export async function verifyArchive(file,names){
  const decoder=new WebAssembly.Instance(module).exports;
  const read=async(start,size)=>new DataView(await file.slice(start,start+size).arrayBuffer());
  const fail=()=>{throw Error('ZIP 回读校验失败');};
  if(file.size<22)fail();
  const end=await read(file.size-22,22);
  if(end.getUint32(0,true)!==0x06054b50||end.getUint32(4,true)!==0||
      end.getUint16(8,true)!==names.length||end.getUint16(10,true)!==names.length||end.getUint16(20,true)!==0)fail();
  const at=end.getUint32(16,true),size=end.getUint32(12,true);
  if(at+size!==file.size-22||size>1024*1024)fail();
  const dir=await read(at,size);let cursor=0,offset=0;
  for(const name of names){
    if(cursor+46>size)fail();
    const n=dir.getUint16(cursor+28,true);
    if(cursor+46+n>size||offset+30+n>at||dir.getUint32(cursor+30,true)!==0)fail();
    if(dir.getUint32(cursor,true)!==0x02014b50||dir.getUint32(cursor+42,true)!==offset||
        new TextDecoder().decode(new Uint8Array(dir.buffer,cursor+46,n))!==name)fail();
    const h=await read(offset,30+n);
    if(h.getUint32(0,true)!==0x04034b50||h.getUint16(8,true)!==8||
        new TextDecoder().decode(new Uint8Array(h.buffer,30))!==name)fail();
    for(let j=4;j<30;j++)if(h.getUint8(j)!==dir.getUint8(cursor+2+j))fail();
    offset+=30+n;
    const next=offset+h.getUint32(18,true);
    if(next>at)fail();
    decoder.zip_start(true,h.getUint32(22,true));
    const ptr=decoder.zip_input();
    let sum;
    try{
      if(next===offset)fail();
      for(let i=offset;i<next;i+=band){
        const data=new Uint8Array(await file.slice(i,Math.min(i+band,next)).arrayBuffer());
        new Uint8Array(decoder.memory.buffer,ptr,data.length).set(data);
        if(!decoder.zip_push(ptr,data.length,i+data.length===next))fail();
      }
    }finally{sum=decoder.zip_close()>>>0;}
    if(sum!==h.getUint32(14,true))fail();
    offset=next;cursor+=46+n;
  }
  if(offset!==at||cursor!==size)fail();
}
