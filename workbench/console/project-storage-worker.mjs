import {MessageChannel, Worker, receiveMessageOnPort} from 'node:worker_threads';
import {paintToolsExecutable} from './paint-tools.mjs';

const workerUrl = new URL('./project-storage-worker-thread.mjs', import.meta.url);

// A separate, lazy writer keeps unrelated reads responsive during a large
// Rust transaction. Each channel has exactly one outstanding request.
const foreground = {}, drafts = {};
let sequence = 0;

function killChildPid(signal) {
  const pid = signal ? Atomics.exchange(signal, 2, 0) : 0;
  if (pid > 0) {
    try { process.kill(pid); } catch {}
  }
}

function stop(channel) {
  const current = channel.state;
  if (!current) return;
  clearTimeout(current.idle);
  channel.state = null;
  killChildPid(current.signal);
  try { current.worker.postMessage({stop: true}); } catch {}
  try { current.port.close(); } catch {}
  void current.worker.terminate().catch(() => {});
}

export function stopProjectStorageWorker() {
  stop(foreground);
  stop(drafts);
}

let exitHooked = false;
function getWorker(channel) {
  if (channel.state) return channel.state;
  const executable = paintToolsExecutable();
  const signalBuffer = new SharedArrayBuffer(16);
  const signal = new Int32Array(signalBuffer);
  const {port1:port,port2:replyPort} = new MessageChannel();
  const worker = new Worker(workerUrl, {
    execArgv: [],
    workerData: {executable, signalBuffer, replyPort},
    transferList: [replyPort],
  });
  worker.unref();
  port.unref();
  const failWaiter = () => {
    if (Atomics.compareExchange(signal, 0, 0, 2) === 0) Atomics.notify(signal, 0);
    if (channel.state?.worker === worker) {
      killChildPid(signal);
      channel.state = null;
    }
  };
  worker.on('error', failWaiter);
  worker.on('exit', failWaiter);
  if (!exitHooked) {
    exitHooked = true;
    process.on('beforeExit', stopProjectStorageWorker);
    process.once('exit', () => {
      killChildPid(foreground.state?.signal);
      killChildPid(drafts.state?.signal);
    });
  }
  channel.state = {worker, signal, port};
  return channel.state;
}

function receive(channel, current, id, timeoutMs) {
  const waited = Atomics.wait(current.signal, 0, 0, timeoutMs);
  const msg = receiveMessageOnPort(current.port)?.message;
  if (waited === 'timed-out' || msg?.id !== id || !msg.ok) {
    if(channel.state === current) stop(channel);
    return null;
  }
  return Buffer.from(msg.output);
}

export function runStorageViaWorker(folder, input, timeoutMs = 30000) {
  const current = getWorker(foreground);
  const id = ++sequence;
  Atomics.store(current.signal, 0, 0);
  if (typeof input === 'string' && input.length > 65536) {
    const payload = new TextEncoder().encode(input).buffer;
    current.worker.postMessage({id, folder, payload}, [payload]);
  } else {
    current.worker.postMessage({id, folder, payload: input});
  }
  return receive(foreground, current, id, timeoutMs);
}

// The event loop normally observes completion asynchronously. Save, undo and
// shutdown may instead drain this exact reply synchronously, without resending.
export function startDraftWrite(folder, request, timeoutMs = 30000) {
  const current = getWorker(drafts);
  if (current.busy) return null;
  clearTimeout(current.idle);
  const id = ++sequence;
  Atomics.store(current.signal, 0, 0);
  current.worker.postMessage({id, folder, request});
  current.busy = true;
  current.worker.ref();
  const wait = Atomics.waitAsync(current.signal, 0, 0, timeoutMs);
  return {
    ready: Promise.resolve(wait.value),
    finish(timedOut) {
      current.busy = false;
      current.worker.unref();
      current.idle = setTimeout(() => {
        if (drafts.state === current) stop(drafts);
      }, 30000).unref();
      const result = receive(drafts, current, id, timedOut ? 0 : timeoutMs);
      if (!result) throw Error('后台写入中断，修改仍在内存中');
      return result;
    },
  };
}
