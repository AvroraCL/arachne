import {MessageChannel, Worker, receiveMessageOnPort} from 'node:worker_threads';
import {paintToolsExecutable} from './paint-tools.mjs';

const workerUrl = new URL('./project-storage-worker-thread.mjs', import.meta.url);

let state = null;
let sequence = 0;

function killChildPid(signal) {
  const pid = signal ? Atomics.load(signal, 2) : 0;
  if (pid > 0) {
    Atomics.store(signal, 2, 0);
    try { process.kill(pid); } catch {}
  }
}

export function stopProjectStorageWorker() {
  if (!state) return;
  const current = state;
  state = null;
  killChildPid(current.signal);
  try { current.worker.postMessage({stop: true}); } catch {}
  try { current.port.close(); } catch {}
  void current.worker.terminate().catch(() => {});
}

let exitHooked = false;
function ensureExitHook() {
  if (exitHooked) return;
  exitHooked = true;
  process.on('beforeExit', () => {
    if (state) stopProjectStorageWorker();
  });
  process.once('exit', () => {
    if (state) killChildPid(state.signal);
  });
}

function getWorker() {
  if (state) return state;
  const executable = paintToolsExecutable();
  const signalBuffer = new SharedArrayBuffer(16);
  const signal = new Int32Array(signalBuffer);
  const channel = new MessageChannel();
  const worker = new Worker(workerUrl, {
    execArgv: [],
    workerData: {executable, signalBuffer, replyPort: channel.port2},
    transferList: [channel.port2],
  });
  worker.unref();
  channel.port1.unref();
  const failWaiter = () => {
    if (Atomics.compareExchange(signal, 0, 0, 2) === 0) {
      Atomics.notify(signal, 0, 1);
    }
  };
  worker.on('error', () => {
    failWaiter();
    if (state?.worker === worker) {
      killChildPid(state.signal);
      state = null;
    }
  });
  worker.on('exit', () => {
    failWaiter();
    if (state?.worker === worker) {
      killChildPid(state.signal);
      state = null;
    }
  });
  ensureExitHook();
  state = {worker, signal, port: channel.port1, executable};
  return state;
}

export function runStorageViaWorker(folder, input, timeoutMs = 30000) {
  const current = getWorker();
  const id = ++sequence;
  Atomics.store(current.signal, 0, 0);
  if (typeof input === 'string' && input.length > 65536) {
    const payload = new TextEncoder().encode(input).buffer;
    current.worker.postMessage({id, folder, payload}, [payload]);
  } else {
    current.worker.postMessage({id, folder, payload: input});
  }
  const waited = Atomics.wait(current.signal, 0, 0, timeoutMs);
  if (waited === 'timed-out') {
    stopProjectStorageWorker();
    return null;
  }
  let msg = receiveMessageOnPort(current.port)?.message;
  while (msg && msg.id !== id) {
    msg = receiveMessageOnPort(current.port)?.message;
  }
  if (!msg || !msg.ok) {
    stopProjectStorageWorker();
    return null;
  }
  return Buffer.from(msg.output);
}
