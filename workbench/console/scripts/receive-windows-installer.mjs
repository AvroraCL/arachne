// No repository write token, release credentials or third-party modules here.
// Format: 12-byte nonce | AES-256-GCM ciphertext | 16-byte tag. AAD is the
// lowercase hex SHA-256 of the unencrypted file supplied by the Mac.
import {createDecipheriv,createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';

const {TRANSFER_ID,TRANSFER_DATA,INSTALLER_HASH,ARCHIVE_HASH,RUNNER_TEMP}=process.env;
const hash=ARCHIVE_HASH??INSTALLER_HASH;
const output=ARCHIVE_HASH?'candidate.arcupdate':'arachne-original-setup.exe';
if(!/^[a-f0-9]{20}$/i.test(TRANSFER_ID)||!/^[a-f0-9]{64}$/.test(hash)||!TRANSFER_DATA)
  throw Error('Missing transfer secret or invalid file identity');
const {key,url}=JSON.parse(TRANSFER_DATA);
const address=new URL(url);
if(!/^[a-f0-9]{64}$/.test(key)||address.protocol!=='https:'||
  !['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(address.hostname))
  throw Error('Invalid GitHub transfer');
const payload=await (async()=>{
  for(let attempt=0;attempt<3;attempt++){
    try{
      const response=await fetch(address,{redirect:'error',signal:AbortSignal.timeout(180000)});
      if(response.ok)return Buffer.from(await response.arrayBuffer());
      await response.body?.cancel();
    }catch{/* Never include a signed URL in the workflow log. */}
  }
  throw Error('GitHub transfer failed or expired');
})();
const decrypt=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),payload.subarray(0,12));
decrypt.setAAD(Buffer.from(hash));
decrypt.setAuthTag(payload.subarray(-16));
const file=decrypt.update(payload.subarray(12,-16));
decrypt.final();
if(createHash('sha256').update(file).digest('hex')!==hash)
  throw Error('Original file SHA256 mismatch');
await writeFile(path.join(RUNNER_TEMP,output),file,{flag:'wx'});
console.log('Verified',output,file.length,'bytes',hash);
