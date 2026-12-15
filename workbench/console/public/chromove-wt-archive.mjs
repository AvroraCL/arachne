// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
// Flat ZIP writer with streamed verification. Game exports additionally enforce BLK references.
import {parseBLK} from './chromove-wt-plan.mjs';
const table=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n;
});
export function crc(bytes){
  let v=-1;
  for(let i=0;i<bytes.length;i++)v=(v>>>8)^table[(v^bytes[i])&255];
  return (v^-1)>>>0;
}
export function gameArchive(plan){
  const zip=checkedArchive([...plan.files,plan.name+'.blk']);
  return {add:zip.add,async finish(){
    const refs=[...new Set(parseBLK(plan.blk).map(e=>e.to))];
    const files=new Set(plan.files);
    if(refs.length!==plan.files.length||refs.some(v=>!files.has(v)||!v.endsWith('.dds')))
      throw Error('贴图文件与 BLK 引用不一致');
    await zip.add(plan.name+'.blk',new TextEncoder().encode(plan.blk));
    return zip.finish();
  }};
}
export function checkedArchive(expected){
  const local=[],central=[];
  let offset=0,length=0,index=0;
  async function add(name,bytes){
    if(name!==expected[index])throw Error('文件与导出列表引用不一致');
    index++;
    if(bytes.length>0xffffffff||index>65535)throw Error('ZIP 文件过大');
    const filename=new TextEncoder().encode(name),sum=crc(bytes);
    const stream=new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const packed=await new Response(stream).blob();
    if(offset+packed.size+length+filename.length*2+128>0xffffffff)throw Error('合并包超过 4 GiB，请分批导出');
    const header=new Uint8Array(30+filename.length),v=new DataView(header.buffer);
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,2048,true);v.setUint16(8,8,true);v.setUint16(12,33,true);
    v.setUint32(14,sum,true);v.setUint32(18,packed.size,true);v.setUint32(22,bytes.length,true);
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
  const read=async(start,size)=>new DataView(await file.slice(start,start+size).arrayBuffer());
  const fail=()=>{throw Error('ZIP 回读校验失败');};
  const end=await read(file.size-22,22);
  if(end.getUint32(0,true)!==0x06054b50||end.getUint16(10,true)!==names.length)fail();
  const at=end.getUint32(16,true),size=end.getUint32(12,true);
  if(at+size!==file.size-22||size>1024*1024)fail();
  const dir=await read(at,size);let cursor=0,offset=0;
  for(const name of names){
    const n=dir.getUint16(cursor+28,true);
    if(dir.getUint32(cursor,true)!==0x02014b50||dir.getUint32(cursor+42,true)!==offset||
        new TextDecoder().decode(new Uint8Array(dir.buffer,cursor+46,n))!==name)fail();
    const h=await read(offset,30+n);
    if(h.getUint32(0,true)!==0x04034b50||h.getUint16(8,true)!==8||
        new TextDecoder().decode(new Uint8Array(h.buffer,30))!==name)fail();
    for(let j=4;j<30;j++)if(h.getUint8(j)!==dir.getUint8(cursor+2+j))fail();
    offset+=30+n;
    const next=offset+h.getUint32(18,true);
    if(next>at)fail();
    let sum=-1,total=0;
    const reader=file.slice(offset,next).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    while(true){
      const {value,done}=await reader.read();if(done)break;
      total+=value.length;
      for(let i=0;i<value.length;i++)sum=(sum>>>8)^table[(sum^value[i])&255];
    }
    if(total!==h.getUint32(22,true)||((sum^-1)>>>0)!==h.getUint32(14,true))fail();
    offset=next;cursor+=46+n;
  }
  if(offset!==at||cursor!==size)fail();
}
