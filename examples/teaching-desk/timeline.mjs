// Exact logical frame scheduler for proof-only Arachne lesson snapshots.
// Snapshot time determines the state; the monitor/pause/render wall clock never does.
export function planLesson(stages, {fps=8, durationSec=10}={}) {
  if (!Array.isArray(stages) || !stages.length || !Number.isInteger(fps) || fps < 1 || fps > 60 ||
      !Number.isFinite(durationSec) || durationSec <= 0 ||
      !Number.isInteger(fps * durationSec) || fps * durationSec > 1800)
    throw Error('invalid lesson timeline');
  if (stages[0].timeSec !== 0 || stages.some((s,i) =>
      !Number.isFinite(s.timeSec) || s.timeSec < 0 || s.timeSec >= durationSec ||
      (i > 0 && stages[i-1].timeSec >= s.timeSec)))
    throw Error('stage times must start at zero and strictly increase before the end');
  const count=fps * durationSec, frames=[];
  let i=0;
  for (let n=0;n<count;n++) {
    const timeSec=n/fps;
    while (i+1<stages.length && stages[i+1].timeSec <= timeSec) i++;
    frames.push({index:n, timestamp_us:Math.round(n*1e6/fps),duration_us:Math.round((n+1)*1e6/fps)-Math.round(n*1e6/fps),
      timeSec,stageIndex:i});
  }
  return {fps,durationSec,count,frames};
}
