import {parentPort, workerData} from 'node:worker_threads';
import {storageReply} from './project-storage-frame.mjs';
import {spawn} from 'node:child_process';

const {executable, signalBuffer, replyPort} = workerData;
const signal = new Int32Array(signalBuffer);

let child = null;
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
  Atomics.notify(signal, 0);
}

function ensureChild() {
  if (child && !child.killed && child.exitCode === null) return child;
  const proc = spawn(executable, ['project-storage-worker'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  child = proc;
  Atomics.store(signal, 2, proc.pid || 0);
  proc.stdout.on('data', chunk => {
    if (child !== proc || !pending) return;
    try {
      const output = pending.read(chunk);
      if (!output) return;
      replyPort.postMessage({id: pending.id, ok: true, output}, [output]);
      pending = null;
      Atomics.store(signal, 0, 1);
      Atomics.notify(signal, 0);
    } catch (err) {
      stopChild();
      failPending(err.message);
    }
  });
  proc.on('error', err => {
    if (child !== proc) return;
    child = null; Atomics.store(signal, 2, 0);
    failPending(err?.message || 'project-storage-worker error');
  });
  proc.stdin.on('error', () => {});
  proc.on('exit', code => {
    if (child !== proc) return;
    child = null; Atomics.store(signal, 2, 0);
    failPending('project-storage-worker exited (' + code + ')');
  });
  return proc;
}

parentPort.on('message', msg => {
  if (msg.stop) {
    stopChild();
    process.exit(0);
  }
  // Even serialization can fail after a successful structured clone.
  // Register the waiter before preparing the frame so catch can wake it.
  pending = {id: msg.id, read: storageReply()};
  try {
    const folderBuf = Buffer.from(msg.folder, 'utf8');
    const payloadBuf = Buffer.from(msg.request ? JSON.stringify(msg.request) : msg.payload);
    const header1 = Buffer.allocUnsafe(4);
    header1.writeUInt32BE(folderBuf.length, 0);
    const header2 = Buffer.allocUnsafe(4);
    header2.writeUInt32BE(payloadBuf.length, 0);
    const proc = ensureChild();
    proc.stdin.cork();
    proc.stdin.write(header1);
    proc.stdin.write(folderBuf);
    proc.stdin.write(header2);
    proc.stdin.write(payloadBuf);
    proc.stdin.uncork();
  } catch (err) {
    stopChild();
    failPending(err?.message || 'project-storage-worker write failed');
  }
});
