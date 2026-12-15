// The installer and its update client are unchanged. Only the mirror is local.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import https from 'node:https';
import path from 'node:path';
import {offlineIndex} from '../../workbench/console/update-transfer.mjs';
import {asset,readJson} from '../../workbench/console/update-format.mjs';

export async function candidateMirror(folder,app,bundle,target){
  const host=await readJson(path.join(app,'resources','build-info.json'));
  const manifest=await offlineIndex(bundle,host,'stable');
  assert.equal(manifest.version,target);
  const route='/'+asset('stable',host.platform);
  const data=await fs.readFile(bundle);
  const cert=path.join(folder,'mirror.crt');
  await fs.writeFile(path.join(folder,'mirror.cnf'),[
    '[req]','distinguished_name=dn','prompt=no','x509_extensions=ext',
    '[dn]','CN=127.0.0.1','[ext]','subjectAltName=IP:127.0.0.1','basicConstraints=CA:TRUE',''
  ].join('\n'));
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-config','mirror.cnf','-keyout','mirror.key','-out','mirror.crt'],{cwd:folder,stdio:'pipe'});
  const stats={bytes:0,ranges:0};
  const server=https.createServer({cert:await fs.readFile(cert),
    key:await fs.readFile(path.join(folder,'mirror.key'))},(req,res)=>{
    if(req.url===route+'.json'){
      console.log('Serving signed candidate manifest',manifest.version);
      return res.end(manifest.bytes);
    }
    const range=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range||'');
    if(req.url!==route+'.arcupdate'||!range)return res.writeHead(404).end();
    const start=Number(range[1]),end=Number(range[2]);
    if(start>end||end>=data.length)return res.writeHead(416).end();
    stats.ranges++;
    stats.bytes+=end-start+1;
    res.writeHead(206,{'Content-Range':'bytes '+start+'-'+end+'/'+data.length,'Content-Length':end-start+1});
    res.end(data.subarray(start,end+1));
  });
  server.on('tlsClientError',error=>console.log('Mirror TLS error',error.message));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  server.unref();
  return {cert,stats,build:manifest.buildId,url:'https://127.0.0.1:'+server.address().port,
    close(){server.close();server.closeAllConnections();}};
}
