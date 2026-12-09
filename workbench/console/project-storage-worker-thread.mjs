import {parentPort, workerData} from 'node:worker_threads';
import {spawn} from 'node:child_process';

const {executable, signalBuffer, replyPort} = workerData;
const signal = new Int32Array(signalBuffer);

let child = null;
let readBuf = Buffer.alloc(0);
let pending = null;

function stopChild() {
  if (!child) return;
  const target = child;
  child = null;
  Atomics.store(signal, 2, 0);
  try { target.stdin.end(); } catch {}
  try { target.kill(); } catch {}
}

function failPending(message) {
  if (!pending) return;
  const current = pending;
  pending = null;
  replyPort.postMessage({id: current.id, ok: false, error: message});
  Atomics.store(signal, 0, 2);
  Atomics.notify(signal, 0, 1);
}

function pumpStdout() {
  while (pending && readBuf.length >= 4) {
    const replyLen = readBuf.readUInt32BE(0);
    if (readBuf.length < 4 + replyLen) break;
    const output = Buffer.from(readBuf.subarray(4, 4 + replyLen));
    readBuf = readBuf.subarray(4 + replyLen);
    const current = pending;
    pending = null;
    replyPort.postMessage({id: current.id, ok: true, output});
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0, 1);
  }
}

function ensureChild() {
  if (child && !child.killed && child.exitCode === null) return child;
  readBuf = Buffer.alloc(0);
  const proc = spawn(executable, ['project-storage-worker'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  child = proc;
  Atomics.store(signal, 2, proc.pid || 0);
  proc.stdout.on('data', chunk => {
    readBuf = readBuf.length ? Buffer.concat([readBuf, chunk]) : chunk;
    pumpStdout();
  });
  proc.on('error', err => {
    if (child === proc) { child = null; Atomics.store(signal, 2, 0); }
    failPending(err?.message || 'project-storage-worker error');
  });
  proc.stdin.on('error', () => {});
  proc.on('exit', code => {
    if (child === proc) { child = null; Atomics.store(signal, 2, 0); }
    failPending('project-storage-worker exited (' + code + ')');
  });
  return proc;
}

parentPort.on('message', msg => {
  if (msg.stop) {
    stopChild();
    process.exit(0);
  }
  try {
    const proc = ensureChild();
    const folderBuf = Buffer.from(msg.folder, 'utf8');
    const payloadBuf = Buffer.isBuffer(msg.payload) ? msg.payload : Buffer.from(msg.payload, 'utf8');
    const header1 = Buffer.allocUnsafe(4);
    header1.writeUInt32BE(folderBuf.length, 0);
    const header2 = Buffer.allocUnsafe(4);
    header2.writeUInt32BE(payloadBuf.length, 0);
    pending = {id: msg.id};
    proc.stdin.write(Buffer.concat([header1, folderBuf, header2, payloadBuf]));
  } catch (err) {
    stopChild();
    failPending(err?.message || 'project-storage-worker write failed');
  }
});
