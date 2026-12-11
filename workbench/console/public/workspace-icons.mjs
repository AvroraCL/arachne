const svg = content => `<svg class="chrome-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${content}</svg>`;

const alignPaths={
  start:'M3 2v16m0-12h13v3H3zm0 6h8v3H3z',
  center:'M10 2v16M3 5h14v3H3zm3 7h8v3H6z',
  end:'M17 2v16M4 6h13v3H4zm5 6h8v3H9z',
  space:'M2 4v12m16-12v12M5 6h3v8H5zm7 0h3v8h-3z'
};

// Boolean selection glyphs are drawn at their displayed size on a 16 px grid.
const boxSelection = (result, guide = '') => `<svg class="chrome-icon" viewBox="0 0 16 16" fill="currentColor" stroke="none" aria-hidden="true" focusable="false">${guide && `<path d="${guide}" opacity=".45"/>`}<path d="${result}" fill-rule="evenodd"/></svg>`;
const twoBoxes = 'M1 1h9v9H1z M6 6h9v9H6z';

export const workspaceIcons = {
  objectMode: svg('<path d="M2.5 7V2.5H7m6 0h4.5V7m0 6v4.5H13m-6 0H2.5V13" stroke-width="1.8"/><rect x="5" y="5" width="10" height="10" rx=".6" fill="currentColor" stroke="none"/>'),
  editMode: svg('<path d="M4 4h12v12H4z" stroke-width="1.8"/><path d="M2 2h4v4H2zm12 0h4v4h-4zm0 12h4v4h-4zM2 14h4v4H2z" fill="currentColor" stroke="none"/>'),
  vertexSelect: svg('<path d="M4 6.5 7.5 3h9v10L13 17H4zM4 6.5h9V17m0-10.5L16.5 3" opacity=".6"/><rect x="2" y="4.5" width="4.2" height="4.2" rx=".6" fill="currentColor" stroke="none"/>'),
  edgeSelect: svg('<path d="M4 6.5 7.5 3h9v10L13 17H4zM4 6.5h9V17m0-10.5L16.5 3" opacity=".6"/><path d="M4 6.5V17" stroke-width="3"/>'),
  faceSelect: svg('<path d="M4 6.5 7.5 3h9v10L13 17m0-10.5L16.5 3" opacity=".65"/><path d="M4 6.5h9V17H4z" fill="currentColor"/>'),
  ...Object.fromEntries(Object.entries(alignPaths).flatMap(([key,d])=>[
    [key+'X',svg(`<path d="${d}"/>`)],[key+'Y',svg(`<path transform="rotate(90 10 10)" d="${d}"/>`)]
  ])),
  plane: svg('<path d="m2 13 5-7h11l-5 7Z" fill="currentColor" fill-opacity=".12"/>'),
  sphere: svg('<circle cx="10" cy="10" r="7.5"/><ellipse cx="10" cy="10" rx="3.4" ry="7.5"/><path d="M3 7q7 4 14 0M3 13q7 3 14 0"/>'),
  cylinder: svg('<ellipse cx="10" cy="5" rx="6.2" ry="2.6"/><path d="M3.8 5v10a6.2 2.6 0 0 0 12.4 0V5"/>'),
  vertex: svg('<rect x="3" y="3" width="14" height="14" rx="1" opacity=".5"/><circle cx="3.5" cy="3.5" r="2" fill="currentColor"/>'),
  edge: svg('<rect x="3" y="3" width="14" height="14" rx="1" opacity=".5"/><path d="M3 3h14" stroke-width="3"/>'),
  face: svg('<rect x="3" y="3" width="14" height="14" rx="1" fill="currentColor" fill-opacity=".45"/>'),
  extrude: svg('<path d="m3 9 7-3 7 3-7 3Zm0 0v5l7 3 7-3V9m-7 3v5M10 7V1m-2 2 2-2 2 2"/>'),
  inset: svg('<path d="M3 3h14v14H3zM7 7h6v6H7zM3 3l4 4m6 6 4 4m0-14-4 4M3 17l4-4"/>'),
  bevel: svg('<path d="M3 4h9l5 5v8H3zM12 4l-4 4 5 5 4-4" fill="currentColor" fill-opacity=".12"/>'),
  loop: svg('<path d="m3 5 12-2 2 12-12 2Z"/><path d="m8 4 2 12" stroke-width="2.4"/>'),
  array: svg('<path d="M2 9h6v7H2zM6 6h6v7H9m1-10h6v7h-3"/>'),
  difference: svg('<path d="M3 7h7v4h4v6H3z" fill="currentColor" fill-opacity=".18"/><rect x="10" y="3" width="7" height="8" stroke-dasharray="1.8 2"/>'),
  smooth: svg('<path d="M2 14c4 0 4-8 8-8s4 5 8 5"/><circle cx="3" cy="14" r="1.2"/><circle cx="10" cy="6" r="1.2"/><circle cx="17" cy="11" r="1.2"/>'),
  axes: svg('<path d="M7 13V3m0 10h10m-10 0-4 4m2-12 2-2 2 2m6 6 2 2-2 2"/>'),
  fileNew: svg('<path d="M4 2h8l4 4v12H4zM12 2v5h4M7 12h6m-3-3v6"/>'),
  save: svg('<path d="M3 3h11l3 3v11H3zM6 3v5h7V3M6 17v-6h8v6"/>'),
  undo: svg('<path d="m7 3-5 5 5 5M2 8h8c5 0 7 3 7 7"/>'),
  redo: svg('<path d="m13 3 5 5-5 5m5-5h-8c-5 0-7 3-7 7"/>'),
  cut: svg('<circle cx="5" cy="14.5" r="2.4"/><circle cx="15" cy="14.5" r="2.4"/><path d="m6.5 12.5 9-10m-2 10-9-10"/>'),
  exportFile: svg('<path d="M10 13V2m-4 4 4-4 4 4M3 12v5h14v-5"/>'),
  layout: svg('<rect x="2.5" y="3" width="15" height="14" rx="1"/><path d="M12 3v14M3 12h9"/>'),
  minimize: svg('<path d="M4 14h12"/>'),
  guideX: svg('<path d="M10 2v16M3 5h4m6 0h4" stroke-dasharray="3 1.5"/>'),
  guideY: svg('<path d="M2 10h16M5 3v4m0 6v4" stroke-dasharray="3 1.5"/>'),
  normal: svg('<path d="m2 13 7 4 9-5-7-4Z"/><path d="M10 12V2m-3 3 3-3 3 3"/>'),
  emission: svg('<circle cx="10" cy="10" r="3.4"/><path d="M10 1v3m0 12v3M1 10h3m12 0h3M3.5 3.5l2 2m9 9 2 2m0-13-2 2m-9 9-2 2"/>'),
  meshObject: svg('<path d="M3 4.5h14L10 16Z" fill="currentColor" fill-opacity=".12" stroke-width="1.5"/><g fill="currentColor" stroke="none"><rect x="1.3" y="2.8" width="3.4" height="3.4"/><rect x="15.3" y="2.8" width="3.4" height="3.4"/><rect x="8.3" y="14.3" width="3.4" height="3.4"/></g>'),
  copy: svg('<rect x="6.5" y="6.5" width="10.5" height="10.5" rx="1.2"/><path d="M4 13V4h9"/>'),
  paste: svg('<path d="M7 5H4v12h12V5h-3"/><rect x="7" y="3" width="6" height="4" rx="1"/><path d="M7 11h6m-6 3h4"/>'),
  download: svg('<path d="M10 3v10m-4-4 4 4 4-4M3 13v4h14v-4"/>'),
  importImage: svg('<rect x="2.5" y="3.5" width="15" height="13" rx="1.3"/><path d="m3 14 4-4 3 3 3-2 4 4"/><circle cx="13.5" cy="7" r="1.2"/>'),
  folder: svg('<path d="M3 15V5h5l2 2h7v8Z"/>'),
  folderThumb: '<svg class="chrome-icon folder-thumb-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false"><path class="folder-back" d="M2.5 5.3A1.7 1.7 0 0 1 4.2 3.6h3.55c.46 0 .9.19 1.22.52l1.06 1.13h5.77a1.7 1.7 0 0 1 1.7 1.7v1.55h-15V5.3Z" fill="#6b7a8c"/><rect class="folder-front" x="2.5" y="6.8" width="15" height="9.6" rx="1.7" fill="#9fb0c4"/><path d="M4.1 7.55h11.8" stroke="#ffffff" stroke-opacity=".35" stroke-width=".9" stroke-linecap="round"/><path d="M3.4 15.65h13.2" stroke="#000000" stroke-opacity=".22" stroke-width=".9" stroke-linecap="round"/></svg>',
  chevron: svg('<path d="m8 5 5 5-5 5"/>'),
  grip: svg('<path d="M7 5h.1M13 5h.1M7 10h.1M13 10h.1M7 15h.1M13 15h.1" stroke-width="2.3"/>'),
  moveUp: svg('<path d="M10 16V4m-5 5 5-5 5 5"/>'),
  moveDown: svg('<path d="M10 4v12m-5-5 5 5 5-5"/>'),
  move: svg('<path d="M10 2v16M2 10h16M7 5l3-3 3 3M7 15l3 3 3-3M5 7l-3 3 3 3m10-6 3 3-3 3"/>'),
  rotate: svg('<path d="M5 5.6a6.5 6.5 0 1 1-1.6 6.8M5 2.4v4.1h4.1"/><circle cx="10" cy="10" r="1" fill="currentColor" stroke="none"/>'),
  scale: svg('<rect x="2.5" y="12.5" width="5" height="5" rx=".6"/><path d="m7.5 12.5 9-9m-6 0h6v6"/>'),
  warp: svg('<path d="M4 5l12-2 2 13L3 15Z M4 5l14 11M16 3L3 15"/><circle cx="10" cy="9.5" r="1.3" fill="currentColor"/>'),
  trash: svg('<path d="M3.5 5.5h13m-11 0 .8 11h7.4l.8-11M7.5 5.5V3h5v2.5m-4 3v5m3-5v5"/>'),
  object: svg('<path d="m10 2 7 4v8l-7 4-7-4V6l7-4Z M3 6l7 4 7-4 M10 10v8"/>'),
  world: svg('<circle cx="10" cy="10" r="7.5"/><ellipse cx="10" cy="10" rx="3.3" ry="7.5"/><path d="M2.5 10h15"/>'),
  material: svg('<circle cx="10" cy="10" r="7"/><path d="M10 3a7 7 0 0 1 0 14Z" fill="currentColor" stroke="none"/>'),
  rendered: svg('<circle cx="10" cy="10" r="7"/><circle cx="10" cy="10" r="3" fill="currentColor" stroke="none"/>'),
  renderCamera: svg('<rect x="2.5" y="5" width="15" height="11" rx="1.4"/><path d="M6 5 7.5 3.5h5L14 5"/><circle cx="10" cy="10.5" r="2.7"/>'),
  renderCameraOff: svg('<path d="m3 3 14 14M3 7v8a1 1 0 0 0 1 1h8M7 5l.5-1.5h5L14 5h2.5a1 1 0 0 1 1 1v6M10 8a2.5 2.5 0 0 1 2.5 2.5"/>'),
  selectable: svg('<path d="m5.5 3.2 9.4 7.5-4.3.7-2.2 4.6Z" fill="currentColor" stroke="currentColor" stroke-width="1"/>'),
  selectableOff: svg('<path d="m5.5 3.2 9.4 7.5-4.3.7-2.2 4.6Z" stroke-width="1.35"/>'),
  holdout: svg('<rect x="2.8" y="4.5" width="14.4" height="11" rx="1.8" fill="currentColor" stroke="none"/><circle cx="10" cy="10" r="3.1" fill="#222" stroke="none"/>'),
  holdoutOff: svg('<rect x="2.8" y="4.5" width="14.4" height="11" rx="1.8"/><circle cx="10" cy="10" r="2.8"/>'),
  excludeToggle: svg('<rect x="3.5" y="3.5" width="13" height="13" rx="2"/><path d="m6.8 10.2 2.2 2.2 4.4-4.8" stroke-width="1.7"/>'),
  collectionNew: svg('<path d="M3 7.5h14v8.5H3zM4.5 5h11v2.5h-11z"/><path d="M10 9.6v4.4M7.8 11.8h4.4"/>'),
  lightPoint: svg('<circle cx="10" cy="10" r="2.6" fill="currentColor" stroke="none"/><circle cx="10" cy="10" r="5.6" stroke-dasharray="2.2 2.2"/>'),
  lightSun: svg('<circle cx="10" cy="10" r="3.4"/><path d="M10 2v2.4m0 11.2V18M2 10h2.4m11.2 0H18M4.3 4.3l1.7 1.7m8 8 1.7 1.7m0-11.4-1.7 1.7m-8 8-1.7 1.7"/>'),
  lightSpot: svg('<circle cx="10" cy="4.2" r="2" fill="currentColor" stroke="none"/><path d="M8.5 6 4 15.5h12L11.5 6"/><ellipse cx="10" cy="15.5" rx="6" ry="1.8"/>'),
  lightArea: svg('<rect x="4" y="3.5" width="12" height="5.5" rx="1" fill="currentColor" fill-opacity=".18"/><path d="M6 12v4.5m4-4.5v5.5m4-5.5v4.5"/>'),
  eye: svg('<path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5Z"/><circle cx="10" cy="10" r="2"/>'),
  hidden: svg('<path d="m3 3 14 14 M7 5.5A9 9 0 0 1 10 5c5 0 8 5 8 5a14 14 0 0 1-2.5 3 M12.5 14.6A9 9 0 0 1 10 15c-5 0-8-5-8-5a14 14 0 0 1 2.5-3"/>'),
  lock: svg('<rect x="4.5" y="8.5" width="11" height="8" rx="1.5"/><path d="M7 8.5V6a3 3 0 0 1 6 0v2.5M10 12v1.4"/>'),
  unlock: svg('<rect x="4.5" y="8.5" width="11" height="8" rx="1.5"/><path d="M7 8.5V6a3 3 0 0 1 5.8-1M10 12v1.4"/>'),
  focus: svg('<path d="M7 3H3v4 M13 3h4v4 M3 13v4h4 M17 13v4h-4"/><circle cx="10" cy="10" r="2.5"/>'),
  search: svg('<circle cx="8.8" cy="8.8" r="4.8"/><path d="m12.3 12.3 4.1 4.1"/>'),
  star: svg('<path d="m10 3 2.2 4.5 4.9.7-3.55 3.5.84 4.9L10 14.3l-4.39 2.3.84-4.9L2.9 8.2l4.9-.7Z"/>'),
  starFilled: svg('<path d="m10 3 2.2 4.5 4.9.7-3.55 3.5.84 4.9L10 14.3l-4.39 2.3.84-4.9L2.9 8.2l4.9-.7Z" fill="currentColor"/>'),
  refresh: svg('<path d="M15.8 7a6.4 6.4 0 1 0 .5 5.5M16 3.5v4h-4"/>'),
  filter: svg('<path d="M3 4h14l-5.5 6.5v5L8.5 17v-6.5Z"/>'),
  fit: svg('<path d="M7 3H3v4 M13 3h4v4 M3 13v4h4 M17 13v4h-4 M7 7h6v6H7Z"/>'),
  grid: svg('<rect x="3" y="3" width="14" height="14" rx="1"/><path d="M3 8h14 M3 13h14 M8 3v14 M13 3v14"/>'),
  transformPivot: svg('<circle cx="6" cy="13" r="3.3"/><circle cx="14" cy="6" r="3.3"/><circle cx="10" cy="9.5" r="1.25" fill="currentColor" stroke="none"/>'),
  pivot: svg('<circle cx="10" cy="10" r="5"/><path d="M10 2v4m0 8v4M2 10h4m8 0h4"/><circle cx="10" cy="10" r="1" fill="currentColor"/>'),
  orthographic: svg('<rect x="4" y="4" width="12" height="12" rx="1"/><path d="M1 7v6 M19 7v6 M7 1h6 M7 19h6"/>'),
  pin: svg('<path d="m7 3 6 0-1 4 3 3v2H5v-2l3-3-1-4Z M10 12v6"/>'),
  close: svg('<path d="m6 6 8 8 M14 6l-8 8"/>'),
  return: svg('<path d="m7 5-4 4 4 4 M3 9h9a4 4 0 0 1 0 8"/>'),
  image: svg('<rect x="2.5" y="3" width="15" height="14" rx="2"/><circle cx="7" cy="7.5" r="1.3"/><path d="m3 14 4-4 3 3 3-5 4 6"/>'),
  history: svg('<path d="M3 8a7 7 0 1 1 0 5 M3 3v5h5 M10 6v4l3 2"/>'),
  pen: svg('<path d="m12 4 4 4 M4 12l9-9 4 4-9 9-5 1 1-5Z"/>'),
  text: svg('<path d="M3 5h14 M10 5v11 M7 16h6 M3 5v2 M17 5v2"/>'),
  ruler: svg('<path d="M3 3v14h14L3 3Zm3 7v4h4Z" fill="currentColor" fill-opacity=".22"/><path d="M7 17v-2m3 2v-2m3 2v-2M3 7h2m-2 3h2"/>'),
  boxTool: svg('<path d="M2.5 4V2.5H5m2 0h3m2 0h3m2 0h.5V5m0 2v3m0 2v3m0 2v.5H15m-2 0h-3m-2 0H5m-2 0h-.5V15m0-2v-3m0-2V6"/><path d="m7 5.8 6.8 5.5-3.1.5-1.7 3.3Z" fill="currentColor" stroke="none"/>'),
  boxReplace: boxSelection('M1 1h14v14H1z M3 3v10h10V3z'),
  boxExtend: boxSelection('M1 1h9v5h5v9H6v-5H1z'),
  boxSubtract: boxSelection('M1 1h9v5H6v4H1z', twoBoxes),
  boxToggle: boxSelection(twoBoxes),
  boxIntersect: boxSelection('M6 6h4v4H6z', twoBoxes),
  marquee: svg('<rect x="3" y="3" width="14" height="14" stroke-dasharray="2 2"/>'),
  colorRange: svg('<circle cx="8" cy="7" r="3"/><circle cx="12" cy="7" r="3"/><circle cx="10" cy="11" r="3"/><path d="M4 16h12"/>'),
  wand: svg('<path d="m3 16 9-9 2 2-9 9zM10 9l2 2M15 2v3m-1.5-1.5h3M17 11v3m-1.5-1.5h3M7 3v3M5.5 4.5h3"/>'),
  maskInvert: svg('<circle cx="10" cy="10" r="7"/><path d="M10 3a7 7 0 0 0 0 14Z" fill="currentColor" stroke="none"/>'),
  maskClear: svg('<rect x="3" y="3" width="14" height="14" rx="2"/><path d="m7 7 6 6m0-6-6 6"/>'),
  chain: svg('<path d="M8.3 12l3.4-4m-6 2.3-1.5 1.8a3 3 0 0 0 4.6 3.8l1.5-1.8m-.6-8.2 1.5-1.8a3 3 0 1 1 4.6 3.8l-1.5 1.8"/>'),
  chainOff: svg('<path d="m5.4 10.6-1.2 1.5a3 3 0 0 0 4.6 3.8l1.2-1.5m0-8.8 1.2-1.5a3 3 0 1 1 4.6 3.8l-1.2 1.5M3 4l14 12"/>'),
  marqueeAdd: svg('<rect x="2.5" y="2.5" width="10" height="10" rx=".4"/><rect x="7.5" y="7.5" width="10" height="10" rx=".4"/><path d="M13 12.5v4m-2-2h4"/>'),
  marqueeSubtract: svg('<rect x="2.5" y="2.5" width="10" height="10" rx=".4"/><rect x="7.5" y="7.5" width="10" height="10" rx=".4"/><path d="M11 14.5h4"/>'),
  marqueeIntersect: svg('<rect x="2.5" y="2.5" width="10" height="10" rx=".4"/><rect x="7.5" y="7.5" width="10" height="10" rx=".4"/><rect x="7.5" y="7.5" width="5" height="5" fill="currentColor" stroke="none"/>'),
  adjustment: svg('<circle cx="10" cy="10" r="6.8"/><path d="M10 3.2a6.8 6.8 0 0 1 0 13.6Z" fill="currentColor" stroke="none"/>'),
  clippingMask: svg('<path d="M6 4v8h9m-3-3 3 3-3 3"/>'),
  paintBucket: svg('<path d="M4 9 9 4l6 6-5 5a1.5 1.5 0 0 1-2 0l-4-4a1.5 1.5 0 0 1 0-2Zm2-6 4 4m-5 3h10m2 2c0 0-2 2-2 3.5a2 2 0 1 0 4 0C19 14 17 12 17 12Z"/>'),
  healBrush: svg('<rect x="3" y="7" width="14" height="6" rx="3" transform="rotate(-42 10 10)"/><path d="m8 8 4 4m-5-2 3 3m0-6 3 3"/>'),
  spotRepair: svg('<path d="m3 15 7-7 2 2-7 7-2-2Zm10-7V3m-2 2.5h4m1 7v-4m-2 2h4"/>'),
  cloneStamp: svg('<path d="M5 12h10l2 2v3H3v-3Zm2 0V9l-1-2a4 4 0 1 1 8 0l-1 2v3M3 15h14"/>'),
  shape: svg('<rect x="3" y="4" width="10" height="11" rx="2"/><path d="M14 8a4 4 0 1 1-3 7"/>'),
  alphaLock: svg('<rect x="3.5" y="3.5" width="13" height="13" rx="1"/><path d="M4 4h4v4H4Zm4 4h4v4H8Zm4-4h4v4h-4ZM4 12h4v4H4Zm8 0h4v4h-4Z" fill="currentColor" stroke="none"/>'),
  ellipseMarquee: svg('<circle cx="10" cy="10" r="7" stroke-dasharray="2 2"/>'),
  lasso: svg('<path d="M5.5 13.5C2 12.3 2 8.3 4.4 6.3c2.9-2.5 9.5-2.7 12.2.2 2.1 2.3.4 5.5-3.4 6.7-2.8.9-6.8.3-7.5 1.9-.9 1.8 1.8 2.4 2.6 1 .5-.9-.2-2.2-1.4-2.7"/>'),
  edgeRefine: svg('<path d="M3 15h5c2 0 2-4 4-4h5M3 12h3m7-4h4M8 9l5-5 2 2-5 5"/>'),
  penPath: svg('<path d="m5 15 2-7 8-4 1 1-4 8-7 2Zm0 0 4-4m4-4 2 2"/><circle cx="10" cy="10" r="1"/>'),
  polygonLasso: svg('<path d="m4 12 3-8 10 3-3 6-7 1m0 0c-2 0-3 2-1 3 2 1 3-2 1-3Z"/><circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none"/>'),
  transform: svg('<path d="M3 7V3h4m6 0h4v4m0 6v4h-4m-6 0H3v-4m7-6v6M7 10h6"/>'),
  drawLasso: svg('<path d="M6 14C3.5 13.5 2.5 11.7 2.5 9.8c0-3.3 3.5-5.3 7.6-5.3 4.5 0 7.4 2 7.4 4.8 0 3.2-3.5 4.9-7.4 4.9-2.7 0-3.7 1.1-3.7 2.2 0 1 .8 1.6 1.5 1.3.9-.4.9-1.6.1-2.4"/>'),
  drawColorRange: svg('<rect x="2.5" y="4" width="15" height="12" rx="1" stroke-dasharray="2 2"/><g fill="currentColor" stroke="none"><circle cx="5.9" cy="10" r="1.5" opacity=".45"/><circle cx="10" cy="10" r="1.5" opacity=".72"/><circle cx="14.1" cy="10" r="1.5"/></g>'),
  drawSpotRepair: svg('<path d="M15.5 11a5.8 5.8 0 1 1-6.6-6.5M6.7 11h.01m3.2 2.8h.01M14 3v6m-3-3h6"/><circle cx="10.6" cy="9.8" r="1.3" fill="currentColor" stroke="none"/>'),
  drawTransform: svg('<path d="M5.5 4h9M16 5.5v9m-1.5 1.5h-9M4 14.5v-9M7.5 12.5l5-5M10 7.5h2.5V10"/><path d="M2.5 2.5h3v3h-3Zm12 0h3v3h-3Zm0 12h3v3h-3Zm-12 0h3v3h-3Z"/>'),
  drawWarp: svg('<path d="M3 4.5c4 1.2 10.2 1.2 14-1.5-1.4 4.1-1.2 9.6.2 13.8-4-1.4-9.4-1-14.2.2 1.2-4.2 1.3-8.8 0-12.5Zm1 6c4.2.8 8.2.2 12-1.3M10.1 5.2c-.7 3.1-.8 7.3-.4 10.8"/>'),
  drawBrush: svg('<path d="m7.8 10.9 6.6-7.7a1.7 1.7 0 0 1 2.4 2.4l-7.7 6.6M10.5 8l1.7 1.7"/><path d="M8.3 11.6c1.6.8 1.2 3-.4 4.1-1 .7-2.5.9-4.9.8 1.1-.9 1.4-1.8 1.5-2.7.2-1.8 2.3-2.9 3.8-2.2Z" fill="currentColor" stroke="none"/>'),
  drawEraser: svg('<path d="m3.5 11.4 6.7-7a1.5 1.5 0 0 1 2.1-.1l4.1 4a1.5 1.5 0 0 1 0 2.1l-5.2 5.4H7.1l-3.6-2.6a1.2 1.2 0 0 1 0-1.8ZM7.4 7.4l6 5.7m-2.2 2.7h6.3"/>'),
  drawEyedropper: svg('<path d="m10 6.3 3.7 3.7m-2.2-2.1 3.7-3.8a1.8 1.8 0 0 1 2.5 2.5l-3.8 3.7m-1.6.3-5.2 5.2-3.4.8.8-3.4 5.2-5.2"/>'),
  drawGradient: svg('<path d="M4 6h4v8H4z" fill="currentColor" stroke="none"/><path d="M8 6h4v8H8z" fill="currentColor" fill-opacity=".53" stroke="none"/><path d="M12 6h4v8h-4z" fill="currentColor" fill-opacity=".2" stroke="none"/><rect x="3" y="5" width="14" height="10" rx="1.2"/>'),
  drawShape: svg('<path d="M11 12.5H3.5v-9h9V8"/><circle cx="13" cy="13" r="4"/>'),
  drawDefaultColors: svg('<path d="M7 7V4h9v9h-3" opacity=".85"/><rect x="3" y="8" width="9" height="8.5" rx=".8" fill="currentColor" stroke="none"/>'),
  drawSwapColors: svg('<path d="M3 7h13m-3.5-3.5L16 7l-3.5 3.5M17 13H4m3.5-3.5L4 13l3.5 3.5"/>'),
  viewNorth: svg('<path d="m10 3 4 12-4-2-4 2z" fill="currentColor" stroke="none"/>'),
  rotateView: svg('<path d="M5 8a6 6 0 1 1 .8 6.3M5 4v4h4"/><path d="m9 10 4 1-3 3z"/>'),
  mirrorView: svg('<path d="M10 3v14M3 14V6l5 8zM17 14V6l-5 8z"/>'),
  hand: svg('<path d="M6 10V6a1 1 0 0 1 2 0v3-5a1 1 0 0 1 2 0v5-6a1 1 0 0 1 2 0v6-4a1 1 0 0 1 2 0v6l1.5-1.5a1.3 1.3 0 0 1 2 1.6l-3 4.4A4 4 0 0 1 11 17H9a4 4 0 0 1-3.3-1.8L3 11a1.3 1.3 0 0 1 2-1.6L6 10Z"/>'),
  brush: svg('<path d="m7.5 11.5 6.7-7.8a1.5 1.5 0 0 1 2.1 2.1l-7.8 6.7M7 12a2.5 2.5 0 0 0-2.5 2.5c0 1-.5 2-1.5 2.5h3a3 3 0 0 0 3-3 2 2 0 0 0-2-2Z"/>'),
  eyedropper: svg('<path d="m11 6 3 3m-4-2 2-2 3 3-2 2m-.7-4.7 2-2a1.4 1.4 0 0 1 2 2l-2 2M11 8l-6 6-.5 1.5-.5.5 1 .5.5-.5L7 16l6-6"/>'),
  eraser: svg('<path d="m8 4 8 6a1.2 1.2 0 0 1 .2 1.7L12 17H7l-4-3a1.2 1.2 0 0 1-.2-1.7l5.2-8.3Zm-3 5 8 6m-6 2h10"/>'),
  gradient: svg('<rect x="3" y="5" width="14" height="10" rx="1"/><path d="M6 5v10m3-10v10m3-10v10" opacity=".7"/><path d="M4 6h2v8H4z" fill="currentColor" stroke="none"/>'),
  mask: svg('<rect x="3" y="4" width="14" height="12" rx="1"/><circle cx="10" cy="10" r="3.2" fill="currentColor" stroke="none"/>'),
  invert: svg('<circle cx="10" cy="10" r="6"/><path d="M10 4a6 6 0 0 1 0 12Z" fill="currentColor" stroke="none"/>'),
  fillLayer: svg('<path d="m3 8 7-4 7 4-7 4-7-4Zm0 4 7 4 7-4"/><path d="m5 9.2 7-4m-4 5.8 7-4"/>'),
  settings: svg('<path d="m8 3 .5-1h3l.5 2 2 .8 2-.5 1.5 2.6-1.5 1.4V11l1.5 1.4-1.5 2.6-2-.5-2 .8-.5 2h-3l-.5-2-2-.8-2 .5-1.5-2.6L4 11V8.3L2.5 7 4 4.3l2 .5 2-.8Z"/><circle cx="10" cy="9.7" r="2.5"/>'),
  plus: svg('<path d="M10 4v12 M4 10h12"/>'),
  info: svg('<circle cx="10" cy="10" r="7"/><path d="M10 9v5 M10 6h.01"/>'),
  refresh: svg('<path d="M16.5 8A6.5 6.5 0 0 0 5 5L2.5 8 M2.5 3v5h5 M3.5 12A6.5 6.5 0 0 0 15 15l2.5-3 M17.5 17v-5h-5"/>'),
  ruler: svg('<path d="M3 4h14v12H3z" opacity=".18" fill="currentColor" stroke="none"/><path d="M3 3h14v4H7v10H3V3Zm4 0v2.5M10.5 3v2M14 3v2.5M3 10.5h2M3 14h2.5"/>')
};

export function decorateWorkspaceButtons(root, selectors) {
  for (const [selector, icon] of Object.entries(selectors)) {
    for (const button of root.querySelectorAll(selector)) {
      if (button.querySelector('.chrome-icon')) continue;
      const label = button.textContent.trim();
      if (!button.hasAttribute('aria-label')) button.setAttribute('aria-label', label);
      button.title ||= button.getAttribute('aria-label');
      const text = document.createElement('span');
      text.className = 'tool-label';
      text.textContent = label;
      button.innerHTML = workspaceIcons[icon];
      button.append(text);
    }
  }
}

export function optionIcons(keys){
  return option=>workspaceIcons[keys[option.value]];
}

export const channelMenuIcon=optionIcons({'':'material',color:'colorRange',metallic:'material',roughness:'rendered',normal:'normal',
  height:'moveUp',emission:'emission',alpha:'alphaLock',ao:'gradient',coverage:'marquee'});
