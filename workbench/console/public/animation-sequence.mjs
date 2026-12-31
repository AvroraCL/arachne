import {sequenceCacheVersion} from './render-validation.mjs';

const frameName=n=>'frame_'+String(n).padStart(6,'0')+'.png';
async function digest(bytes){
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export const sequenceId=stamp=>digest(new TextEncoder().encode(sequenceCacheVersion+stamp));

async function write(folder,name,data){
  const handle=await folder.getFileHandle(name,{create:true});
  const stream=await handle.createWritable();
  try{await stream.write(data);await stream.close();}
  catch(error){await stream.abort().catch(()=>{});throw error;}
}

// Each directory is scoped to the complete render settings and revision.
// A separate receipt is published only after the corresponding PNG closes.
export async function frameDirectory(parent,stamp,resume){
  const id=resume?await sequenceId(stamp):crypto.randomUUID();
  const folder=await parent.getDirectoryHandle('Arachne-'+id,{create:true});
  const receipts=resume&&await folder.getDirectoryHandle('checksums',{create:true});
  let previous,checksum;
  return {
    async complete(n){
      if(!resume)return false;
      const name=frameName(n);
      try{
        const receipt=await (await receipts.getFileHandle(name+'.sha256')).getFile();
        if(receipt.size>100)return false;
        const [size,hash]= (await receipt.text()).split(' ');
        const file=await (await folder.getFileHandle(name)).getFile();
        return file.size>0&&String(file.size)===size&&await digest(await file.arrayBuffer())===hash;
      }catch(e){if(e.name==='NotFoundError')return false;throw e;}
    },
    async save(n,png){
      const name=frameName(n);
      await write(folder,name,png);
      if(resume){
        if(previous!==png){
          checksum=await digest(await png.arrayBuffer());
          previous=png;
        }
        await write(receipts,name+'.sha256',png.size+' '+checksum);
      }
    }
  };
}

// PNG is already compressed. Close each independent ZIP before the next
// frame would exceed the working budget or the ZIP32 entry count.
export async function sequenceArchives(deliver,budget=192*1024**2,extension='png'){
  const {Zip,ZipPassThrough}=await import('three/addons/libs/fflate.module.js');
  let archive,parts,size,first,last,entries,failure,source,payload,checksum;
  function close(){
    if(!archive)return;
    archive.end();
    if(failure)throw failure;
    deliver(new Blob(parts,{type:'application/zip'}),'Arachne-'+first+'-'+last+'.zip');
    parts=null;archive=null;
  }
  return {
    async save(n,png){
      const name=frameName(n).replace(/png$/,extension);
      // Local header, descriptor, central directory and two ASCII filenames.
      // A single oversized frame still gets its own complete ZIP.
      const entrySize=30+16+46+2*name.length+png.size;
      if(archive&&(size+entrySize>budget||entries>=65534))close();
      if(!archive){
        first=n;entries=0;size=22;parts=[]; // End of central directory
        archive=new Zip((err,data)=>{
          if(err)failure=err;
          // ZipPassThrough forwards the same bytes after computing the CRC.
          // Keep the immutable Blob instead of copying every payload at close.
          else parts.push(data===payload?source:data);
        });
      }
      if(source===png){
        // The same immutable frame may span several volumes. Feed a stored
        // ZIP entry with its existing checksum instead of scanning it again.
        const file={filename:name,compression:0,size:payload.length,crc:checksum};
        archive.add(file);
        file.ondata(null,payload,true);
      }else{
        payload=new Uint8Array(await png.arrayBuffer());
        source=png;
        const file=new ZipPassThrough(name);
        archive.add(file);
        file.push(payload,true);
        checksum=file.crc;
      }
      if(failure)throw failure;
      entries++;last=n;size+=entrySize;
    },
    close(){close();source=payload=null;}
  };
}
