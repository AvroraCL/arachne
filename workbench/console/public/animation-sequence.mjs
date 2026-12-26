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
      if(resume)await write(receipts,name+'.sha256',png.size+' '+await digest(await png.arrayBuffer()));
    }
  };
}

// PNG is already compressed. Close each independent ZIP before the next
// frame would exceed the working budget or the ZIP32 entry count.
export async function sequenceArchives(deliver,budget=192*1024**2,extension='png'){
  const {Zip,ZipPassThrough}=await import('three/addons/libs/fflate.module.js');
  let archive,parts,size,first,last,entries,failure;
  function close(){
    if(!archive)return;
    archive.end();
    if(failure)throw failure;
    deliver(new Blob(parts,{type:'application/zip'}),'Arachne-'+first+'-'+last+'.zip');
    parts=null;archive=null;
  }
  return {
    async save(n,png){
      if(archive&&(size+png.size+160>budget||entries>=65534))close();
      if(!archive){
        first=n;entries=size=0;parts=[];
        archive=new Zip((err,data)=>{
          if(err)failure=err;
          else{parts.push(data);size+=data.byteLength;}
        });
      }
      const file=new ZipPassThrough(frameName(n).replace(/png$/,extension));
      archive.add(file);
      file.push(new Uint8Array(await png.arrayBuffer()),true);
      if(failure)throw failure;
      entries++;last=n;
    },
    close
  };
}
