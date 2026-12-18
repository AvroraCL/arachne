// Chrome Headless Shell defaults to software rendering on some platforms,
// even on machines with a working Metal adapter. Share the hardware path
// between stills and films. Software fallback is a separate caller choice.
export function hardwareRenderArgs(platform=process.platform){
  return platform==='darwin'?['--enable-gpu','--use-angle=metal']:['--enable-gpu'];
}
