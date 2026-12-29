import {boardGuides, guideLine, guideSpace, insertGuide} from './image-guides.mjs';
import {createContextActions} from './area-chrome.mjs';
import {canvasCoordinates} from './image-canvas-coordinates.mjs';
import {documentFrame, editingSide} from './image-document-size.mjs';

const RULER_SIZE = 20;
const MAJOR_STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];
const STORAGE_KEY = 'arachne-image-rulers-v1';

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

function chooseMajorStep(pxPerUnit, minSpacing = 58) {
  if (!Number.isFinite(pxPerUnit) || pxPerUnit <= 0) return 100;
  for (const step of MAJOR_STEPS) {
    if (step * pxPerUnit >= minSpacing) return step;
  }
  return MAJOR_STEPS.at(-1);
}

function loadFallbackPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (raw && typeof raw === 'object') return raw;
  } catch {}
  return {};
}

function saveFallbackPrefs(data) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch {}
}

export function createImageRulers({
  stage,
  canvas,
  getDocument,
  getDocumentId,
  getMode,
  getAngle,
  saved, legacy, projectId,
  onChange,
  onError,
  signal,
}) {
  const fallback = loadFallbackPrefs();
  const ownsFallback = !fallback.projectId || fallback.projectId === projectId;
  let visible = saved?.visible ?? fallback.visible ?? true;
  let guidesVisible = saved?.guidesVisible ?? legacy?.showGuides ?? fallback.guidesVisible ?? true;
  let guidesLocked = saved?.guidesLocked ?? fallback.guidesLocked ?? false;
  let unit = (saved?.unit ?? fallback.unit) === 'percent' ? 'percent' : 'px';
  const validOrigin = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
  const positions = saved ?? (ownsFallback ? fallback : null);
  const origins = new Map(Object.entries(positions?.originsByDoc ?? {}).filter(([, value]) => validOrigin(value)));
  // Older layouts saved one offset. Migrate it only to the restored board.
  let legacyOrigin = !positions?.originsByDoc && validOrigin(positions?.origin) ? positions.origin : null;
  function boardOrigin() {
    const id = getDocumentId?.();
    if (id && legacyOrigin) {
      if (legacyOrigin.some(Boolean)) origins.set(id, legacyOrigin);
      legacyOrigin = null;
    }
    return origins.get(id) ?? [0, 0];
  }
  const boards = boardGuides(saved?.guidesByDoc ?? (ownsFallback ? fallback.guidesByDoc : null), legacy?.guides);
  let cachedSnap, lastPointer;
  let cursorStage = null; // [sx, sy] in stage-local CSS px
  let drag = null; // {kind: 'guide'|'origin', ...}
  let hasDoc = false;
  let rafId = null;

  // DOM structure inside stage
  const root = el('div', 'document-rulers');
  root.setAttribute('aria-hidden', 'false');

  const corner = el('button', 'document-ruler-corner');
  corner.type = 'button';
  corner.title = '拖出以重设标尺原点 · 双击重置为 (0, 0)';
  corner.setAttribute('aria-label', '标尺原点控制（拖动重设原点，双击重置）');

  const topCanvas = el('canvas', 'document-ruler-top');
  topCanvas.setAttribute('aria-label', '水平标尺（向下拖出水平参考线，右键切换单位）');
  const leftCanvas = el('canvas', 'document-ruler-left');
  leftCanvas.setAttribute('aria-label', '垂直标尺（向右拖出垂直参考线，右键切换单位）');

  const guidesLayer = el('div', 'document-guides-layer');
  const originGuide = el('div', 'document-origin-crosshair');
  originGuide.hidden = true;
  const readout = el('div', 'document-ruler-readout');
  readout.hidden = true;

  root.append(corner, topCanvas, leftCanvas);
  stage.append(guidesLayer, originGuide, root, readout);

  const menu = createContextActions('标尺与参考线', error => onError?.(error));

  function persist() {
    const serialized = getState();
    cachedSnap = null;
    saveFallbackPrefs({...serialized, projectId});
    onChange?.();
  }

  function docGuides(create = false) {
    return boards.list(getDocumentId?.(), getDocument(), create);
  }

  function snapTargets() {
    if (!guidesVisible) return;
    const id = getDocumentId?.(), doc = getDocument();
    if (cachedSnap?.doc !== doc || cachedSnap?.id !== id)
      cachedSnap = {doc, id, guides: boards.snap(id, doc)};
    return cachedSnap?.guides;
  }

  function docMetrics() {
    const doc = getDocument?.();
    if (!doc || canvas.hidden) return null;
    const rect = stage.getBoundingClientRect();
    if (rect.width < RULER_SIZE + 4 || rect.height < RULER_SIZE + 4) return null;
    const [fx, fy, fw, fh] = documentFrame(doc);
    const width = doc.width ?? editingSide;
    const height = doc.height ?? editingSide;
    const coords = canvasCoordinates(canvas);
    const toLocal = coords.toLocal(rect);
    const p00 = toLocal([fx / editingSide, fy / editingSide]);
    const p10 = toLocal([(fx + fw) / editingSide, fy / editingSide]);
    const p01 = toLocal([fx / editingSide, (fy + fh) / editingSide]);
    const angle = getAngle?.() || 0;
    return {
      doc, rect, width, height, fx, fy, fw, fh, angle, coords, toLocal, origin: boardOrigin(),
      p00, p10, p01,
      // Stage px per 1 doc px along X / Y when unrotated (or projected magnitude)
      dxPerPx: (p10[0] - p00[0]) / width,
      dyPerPx: (p01[1] - p00[1]) / height,
      scaleX: Math.hypot(p10[0] - p00[0], p10[1] - p00[1]) / width,
      scaleY: Math.hypot(p01[0] - p00[0], p01[1] - p00[1]) / height,
    };
  }

  function clientToDoc(m, clientX, clientY) {
    const [u, v] = m.coords.fromClient(clientX, clientY);
    return [
      (u * editingSide - m.fx) * (m.width / m.fw),
      (v * editingSide - m.fy) * (m.height / m.fh),
    ];
  }

  function docToStage(m, docX, docY) {
    const u = (m.fx + docX * (m.fw / m.width)) / editingSide;
    const v = (m.fy + docY * (m.fh / m.height)) / editingSide;
    return m.toLocal([u, v]);
  }

  function formatCoord(docPx, axis, m) {
    const rel = docPx - (axis === 'v' ? m.origin[0] : m.origin[1]);
    if (unit === 'percent') {
      const span = axis === 'v' ? m.width : m.height;
      return ((rel / span) * 100).toFixed(1) + '%';
    }
    return Number(rel.toFixed(2)) + ' px';
  }

  function snapDocPos(docPx, axis, m) {
    const o = axis === 'v' ? m.origin[0] : m.origin[1];
    const rel = docPx - o;
    if (unit === 'percent') {
      const span = axis === 'v' ? m.width : m.height;
      const pct = (rel / span) * 100;
      const step = chooseMajorStep(((axis === 'v' ? m.scaleX : m.scaleY) * span) / 100) / 10;
      const snappedPct = Math.round(pct / step) * step;
      return o + (snappedPct / 100) * span;
    }
    const pxPerDoc = axis === 'v' ? m.scaleX : m.scaleY;
    const minor = Math.max(1, chooseMajorStep(pxPerDoc) / 10);
    return o + Math.round(rel / minor) * minor;
  }

  function drawRulerAxis(rulerCanvas, axis, m) {
    const isH = axis === 'h';
    const cssW = Math.max(1, Math.floor(isH ? m.rect.width - RULER_SIZE : RULER_SIZE));
    const cssH = Math.max(1, Math.floor(isH ? RULER_SIZE : m.rect.height - RULER_SIZE));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (rulerCanvas.width !== targetW || rulerCanvas.height !== targetH) {
      rulerCanvas.width = targetW;
      rulerCanvas.height = targetH;
    }
    const ctx = rulerCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background matching PS dark rulers
    ctx.fillStyle = '#262626';
    ctx.fillRect(0, 0, cssW, cssH);

    // Subtle inner divider border
    ctx.fillStyle = '#141414';
    if (isH) ctx.fillRect(0, cssH - 1, cssW, 1);
    else ctx.fillRect(cssW - 1, 0, 1, cssH);

    const spanDoc = isH ? m.width : m.height;
    const originDoc = isH ? m.origin[0] : m.origin[1];

    // Map ruler screen coordinate s (0..cssLen) <-> display value (in px or %)
    // When unrotated, exact linear projection along stage edge; when rotated, project along screen axis from document center.
    let sToUnit, unitToS, pxPerUnit;
    const docCenterStage = docToStage(m, m.width / 2, m.height / 2);
    const docPerScreen = isH
      ? (Math.abs(m.dxPerPx) > 1e-6 && Math.abs(m.angle) < 0.05 ? 1 / m.dxPerPx : 1 / Math.max(m.scaleX, 1e-6))
      : (Math.abs(m.dyPerPx) > 1e-6 && Math.abs(m.angle) < 0.05 ? 1 / m.dyPerPx : 1 / Math.max(m.scaleY, 1e-6));

    const refDocStart = isH
      ? (Math.abs(m.angle) < 0.05
          ? (RULER_SIZE - m.p00[0]) * docPerScreen
          : m.width / 2 + (RULER_SIZE - docCenterStage[0]) * docPerScreen)
      : (Math.abs(m.angle) < 0.05
          ? (RULER_SIZE - m.p00[1]) * docPerScreen
          : m.height / 2 + (RULER_SIZE - docCenterStage[1]) * docPerScreen);

    const unitScale = unit === 'percent' ? 100 / spanDoc : 1;
    pxPerUnit = Math.abs(1 / (docPerScreen * unitScale));
    sToUnit = s => (refDocStart + s * docPerScreen - originDoc) * unitScale;
    unitToS = u => ((u / unitScale + originDoc) - refDocStart) / docPerScreen;

    // Highlight document bounds subtly on ruler (like PS subtle active range)
    const docMinS = unitToS((0 - originDoc) * unitScale);
    const docMaxS = unitToS((spanDoc - originDoc) * unitScale);
    const b0 = Math.max(0, Math.min(docMinS, docMaxS));
    const b1 = Math.min(isH ? cssW : cssH, Math.max(docMinS, docMaxS));
    if (b1 > b0) {
      ctx.fillStyle = '#2d2d2d';
      if (isH) ctx.fillRect(b0, 0, b1 - b0, cssH - 1);
      else ctx.fillRect(0, b0, cssW - 1, b1 - b0);
    }

    const majorStep = chooseMajorStep(pxPerUnit, isH ? 60 : 54);
    const subDivs = 10;
    const minorStep = majorStep / subDivs;

    const uA = sToUnit(0);
    const uB = sToUnit(isH ? cssW : cssH);
    const uMin = Math.min(uA, uB);
    const uMax = Math.max(uA, uB);
    const firstMajor = Math.floor(uMin / majorStep) * majorStep;
    const lastMajor = Math.ceil(uMax / majorStep) * majorStep;

    ctx.strokeStyle = '#6b6b6b';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#a6a6a6';
    ctx.font = '9px "Segoe UI", "Inter", system-ui, sans-serif';
    ctx.textBaseline = 'top';

    const maxTicks = 400;
    let count = 0;
    ctx.beginPath();
    for (let major = firstMajor; major <= lastMajor + minorStep * 0.5 && count < maxTicks; major += majorStep, count++) {
      const majorS = Math.round(unitToS(major)) + 0.5;
      // Draw 10 subdivisions from this major to next
      for (let i = 0; i < subDivs; i++) {
        const val = major + i * minorStep;
        const s = Math.round(unitToS(val)) + 0.5;
        if (s < -1 || s > (isH ? cssW : cssH) + 1) continue;
        const tickLen = i === 0 ? (isH ? cssH - 1 : cssW - 1) : (i === 5 ? 7 : 4);
        if (isH) {
          ctx.moveTo(s, cssH - 1);
          ctx.lineTo(s, cssH - 1 - tickLen);
        } else {
          ctx.moveTo(cssW - 1, s);
          ctx.lineTo(cssW - 1 - tickLen, s);
        }
      }
      // Label at major tick
      if (majorS >= -20 && majorS <= (isH ? cssW : cssH) + 20) {
        const rounded = Math.abs(major) < 1e-6 ? 0 : Number(major.toFixed(2));
        const label = String(rounded);
        if (isH) {
          ctx.fillText(label, majorS + 3, 2);
        } else {
          // Photoshop-style stacked vertical digits on left ruler
          const chars = [...label];
          let cy = majorS + 2;
          for (const ch of chars) {
            ctx.fillText(ch, 3, cy);
            cy += 9;
          }
        }
      }
    }
    ctx.stroke();

    // Active cursor marker line (crisp white PS cursor tick)
    if (cursorStage) {
      const cs = (isH ? cursorStage[0] : cursorStage[1]) - RULER_SIZE;
      if (cs >= 0 && cs <= (isH ? cssW : cssH)) {
        ctx.fillStyle = '#efefef';
        if (isH) ctx.fillRect(Math.round(cs) - 0.5, 2, 1.5, cssH - 4);
        else ctx.fillRect(2, Math.round(cs) - 0.5, cssW - 4, 1.5);
      }
    }
  }

  function renderGuides(m) {
    const show = hasDoc && guidesVisible && !!m;
    guidesLayer.hidden = !show;
    if (!show) return;
    const list = docGuides(false);
    // A workspace snapshot or snap query during a drag must see only
    // committed guides. Render the tentative position separately.
    const draft = drag?.kind === 'guide' ? drag.guide : null;
    const activeGuides = draft && drag.isNew ? [...list, draft] : list;
    const interactive = !guidesLocked && ['move', 'orbit'].includes(getMode?.());
    guidesLayer.toggleAttribute('data-guides-interactive', interactive);
    guidesLayer.replaceChildren();
    for (const saved of activeGuides) {
      const guide = saved.id === draft?.id ? draft : saved;
      const isH = guide.axis === 'h';
      const segment = guideLine(m, guide);
      if (!segment) continue;
      const line = el('div', 'document-guide-line');
      line.dataset.axis = guide.axis;
      line.dataset.guideId = guide.id;
      if (drag?.kind === 'guide' && drag.guide.id === guide.id) line.setAttribute('data-dragging', '');
      const {x, y, length, angle} = segment;
      line.style.left = (isH ? x - length / 2 : x) + 'px';
      line.style.top = (isH ? y : y - length / 2) + 'px';
      line.style[isH ? 'width' : 'height'] = length + 'px';
      line.style.transform = 'rotate(' + angle + 'rad)';
      line.title = `${isH ? '水平' : '垂直'}参考线 · ${formatCoord(guide.pos, isH ? 'h' : 'v', m)}${guidesLocked ? '（已锁定）' : ' · 拖动调整，拖回标尺删除'}`;
      line.setAttribute('role','img');
      line.setAttribute('aria-label',line.title);
      line.addEventListener('pointerdown', event => {
        if (event.button !== 0 || guidesLocked) return;
        const allowDrag = interactive || event.ctrlKey || event.metaKey;
        if (!allowDrag) return;
        event.preventDefault();
        event.stopPropagation();
        startGuideDrag(event, guide, false);
      });
      line.addEventListener('contextmenu', event => {
        event.preventDefault();
        event.stopPropagation();
        openGuideContextMenu(event, guide);
      });
      guidesLayer.append(line);
    }
  }

  function paintNow(onlyTicks = false) {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
    const m = docMetrics();
    hasDoc = !!m;
    const showRulers = hasDoc && visible;
    root.hidden = !showRulers;
    stage.toggleAttribute('data-rulers-visible', showRulers);
    if (showRulers) {
      drawRulerAxis(topCanvas, 'h', m);
      drawRulerAxis(leftCanvas, 'v', m);
    }
    if (!onlyTicks) renderGuides(m);
    cursorOnly = false;
  }

  let cursorOnly = false;
  function schedulePaint(cursor = false) {
    // Cursor ticks don't invalidate guides or their pointer targets.
    if (rafId !== null) {
      if (cursor !== true) cursorOnly = false;
      return;
    }
    cursorOnly = cursor === true;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      paintNow(cursorOnly);
    });
  }

  function showReadout(clientX, clientY, text) {
    const rect = stage.getBoundingClientRect();
    readout.textContent = text;
    readout.hidden = false;
    // Resolve the label's own size in CSS so both coordinates fit against
    // the stage edges without a synchronous layout read on every move.
    const min = visible ? RULER_SIZE + 8 : 8;
    const x = Math.max(min, clientX - rect.left + 14);
    const y = Math.max(min, clientY - rect.top + 14);
    readout.style.transform = `translate(min(${x}px, calc(${rect.width - 4}px - 100%)), min(${y}px, calc(${rect.height - 4}px - 100%)))`;
  }

  function hideReadout() {
    readout.hidden = true;
  }

  function startGuideDrag(event, guide, isNew) {
    const m = docMetrics();
    if (!m || drag) return;
    drag = {kind: 'guide', board: getDocumentId?.(), pointerId: event.pointerId, guide: {...guide}, isNew, initialAxis: guide.axis};
    stage.setAttribute('data-guide-dragging', guide.axis);
    updateGuideDrag(event);
    window.addEventListener('pointermove', onWindowPointerMove, {signal});
    window.addEventListener('pointerup', onWindowPointerUp, {signal});
    window.addEventListener('pointercancel', onWindowPointerCancel, {signal});
  }

  function guideDeleteZone(event, axis, rect) {
    const offset = axis === 'h' ? event.clientY - rect.top : event.clientX - rect.left;
    return offset < (visible ? RULER_SIZE : 0) || offset >= (axis === 'h' ? rect.height : rect.width);
  }

  function updateGuideDrag(event) {
    const m = docMetrics();
    if (!m || !drag || drag.kind !== 'guide') return;
    const axis = event.altKey ? (drag.initialAxis === 'h' ? 'v' : 'h') : drag.initialAxis;
    drag.guide.axis = axis;
    stage.setAttribute('data-guide-dragging', axis);
    const [dx, dy] = clientToDoc(m, event.clientX, event.clientY);
    let pos = axis === 'h' ? dy : dx;
    if (event.shiftKey) pos = snapDocPos(pos, axis === 'h' ? 'h' : 'v', m);
    drag.guide.pos = pos;
    cursorStage = [event.clientX - m.rect.left, event.clientY - m.rect.top];
    const inDeleteZone = guideDeleteZone(event, axis, m.rect);
    showReadout(event.clientX, event.clientY, inDeleteZone
      ? '松开以删除参考线'
      : `${axis === 'h' ? 'Y' : 'X'}: ${formatCoord(pos, axis === 'h' ? 'h' : 'v', m)}`);
    paintNow();
  }

  function finishGuideDrag(event, cancelled = false) {
    const current = drag;
    drag = null;
    stage.removeAttribute('data-guide-dragging');
    hideReadout();
    window.removeEventListener('pointermove', onWindowPointerMove);
    window.removeEventListener('pointerup', onWindowPointerUp);
    window.removeEventListener('pointercancel', onWindowPointerCancel);
    if (!current || current.kind !== 'guide') return;
    const m = docMetrics();
    if (cancelled || !m || current.board !== getDocumentId?.()) {
      paintNow();
      return;
    }
    const list = docGuides(true);
    const index = list.findIndex(g => g.id === current.guide.id);
    if (guideDeleteZone(event, current.guide.axis, m.rect)) {
      if (index >= 0) {
        list.splice(index, 1);
        persist();
      }
    } else if (current.isNew || index >= 0) {
      if (current.isNew) {
        guidesVisible = true;
        list.push(current.guide);
      } else list[index] = current.guide;
      persist();
    }
    paintNow();
  }

  function startOriginDrag(event) {
    const m = docMetrics();
    if (!m || drag) return;
    drag = {kind: 'origin', board: getDocumentId?.(), pointerId: event.pointerId};
    originGuide.hidden = false;
    updateOriginDrag(event);
    window.addEventListener('pointermove', onWindowPointerMove, {signal});
    window.addEventListener('pointerup', onWindowPointerUp, {signal});
    window.addEventListener('pointercancel', onWindowPointerCancel, {signal});
  }

  function updateOriginDrag(event) {
    const m = docMetrics();
    if (!m || !drag || drag.kind !== 'origin') return;
    const sx = event.clientX - m.rect.left;
    const sy = event.clientY - m.rect.top;
    cursorStage = [sx, sy];
    originGuide.style.setProperty('--origin-x', sx + 'px');
    originGuide.style.setProperty('--origin-y', sy + 'px');
    let [dx, dy] = clientToDoc(m, event.clientX, event.clientY);
    if (event.shiftKey) {
      dx = snapDocPos(dx, 'v', m);
      dy = snapDocPos(dy, 'h', m);
    }
    drag.nextOrigin = [Math.round(dx), Math.round(dy)];
    showReadout(event.clientX, event.clientY, `原点 X: ${Math.round(dx)} px · Y: ${Math.round(dy)} px`);
    paintNow();
  }

  function finishOriginDrag(event, cancelled = false) {
    const current = drag;
    drag = null;
    originGuide.hidden = true;
    hideReadout();
    window.removeEventListener('pointermove', onWindowPointerMove);
    window.removeEventListener('pointerup', onWindowPointerUp);
    window.removeEventListener('pointercancel', onWindowPointerCancel);
    if (!cancelled && current?.nextOrigin && current.board === getDocumentId?.()) {
      const m = docMetrics();
      const inside = m && (event.clientX - m.rect.left) > RULER_SIZE && (event.clientY - m.rect.top) > RULER_SIZE;
      if (inside) {
        origins.set(current.board, current.nextOrigin);
        persist();
      }
    }
    paintNow();
  }

  function onWindowPointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.kind === 'guide') updateGuideDrag(event);
    else if (drag.kind === 'origin') updateOriginDrag(event);
  }

  function onWindowPointerUp(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    onWindowPointerMove(event);
    if (drag.kind === 'guide') finishGuideDrag(event, false);
    else if (drag.kind === 'origin') finishOriginDrag(event, false);
  }

  function onWindowPointerCancel(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.kind === 'guide') finishGuideDrag(event, true);
    else if (drag.kind === 'origin') finishOriginDrag(event, true);
  }

  function cancelDrag() {
    if (!drag) return;
    cursorStage = null;
    onWindowPointerCancel(drag);
  }

  window.addEventListener('blur', cancelDrag, {signal});
  window.addEventListener('keydown', event => {
    if (!drag || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancelDrag();
  }, {signal, capture: true});

  function addCenterGuides() {
    const m = docMetrics();
    if (!m || guidesLocked) return;
    const list = docGuides(true);
    guidesVisible = true;
    insertGuide(list, 'v', m.width / 2);
    insertGuide(list, 'h', m.height / 2);
    persist();
    paintNow();
  }

  function clearGuides() {
    if (guidesLocked) return;
    docGuides().length = 0;
    persist();
    paintNow();
  }

  function resetOrigin() {
    if (!origins.delete(getDocumentId?.())) return;
    persist();
    paintNow();
  }

  function guideActions() {
    return [
      {label: '添加画布中心参考线', icon: 'plus', enabled: !guidesLocked, run: addCenterGuides},
      {label: guidesVisible ? '隐藏参考线' : '显示参考线', icon: guidesVisible ? 'hidden' : 'eye',
        shortcut: 'Ctrl+;', run: () => setGuidesVisible(!guidesVisible)},
      {label: guidesLocked ? '解锁参考线' : '锁定参考线', run: () => setGuidesLocked(!guidesLocked)},
      {label: '清除全部参考线', icon: 'trash', enabled: !guidesLocked && !!docGuides().length, run: clearGuides},
    ];
  }

  function openMoveGuides(event) {
    const doc = getDocument(), m = docMetrics();
    if (!doc || !m) return;
    const button = event.currentTarget, rect = button.getBoundingClientRect();
    const space = guideSpace(doc);
    const point = lastPointer?.id === getDocumentId?.() ? lastPointer.at : null;
    const actions = ['v', 'h'].map((axis, i) => {
      const size = i ? m.height : m.width;
      const value = point ? space.pixels(i, point[i]) : -1;
      const pos = value >= 0 && value <= size ? Math.round(value) : size / 2;
      return {label: (i ? '水平' : '垂直') + '参考线 ' + formatCoord(pos, axis, m),
        icon: i ? 'guideY' : 'guideX', enabled: !guidesLocked, run() {
          if (guidesLocked || doc !== getDocument()) return;
          insertGuide(docGuides(true), axis, pos);
          guidesVisible = true;
          persist();
          paintNow();
        }};
    });
    menu.open({clientX: rect.left, clientY: rect.bottom}, '参考线', [...actions, null, ...guideActions()]);
  }

  function openRulerContextMenu(event) {
    const items = [
      {label: '像素 (px)', shortcut: unit === 'px' ? '✓' : '', run: () => setUnit('px')},
      {label: '百分比 (%)', shortcut: unit === 'percent' ? '✓' : '', run: () => setUnit('percent')},
      null, ...guideActions(), null,
      {label: '重置标尺原点 (0, 0)', enabled: boardOrigin().some(Boolean), run: resetOrigin},
      {label: '隐藏标尺', shortcut: 'Ctrl+R', run: () => setVisible(false)},
    ];
    menu.open(event, '标尺与参考线', items);
  }

  function openGuideContextMenu(event, guide) {
    const items = [
      {
        label: '删除此参考线', enabled: !guidesLocked,
        run: () => {
          const list = docGuides(false);
          const idx = list.findIndex(g => g.id === guide.id);
          if (idx >= 0) { list.splice(idx, 1); persist(); paintNow(); }
        },
      },
      {label: guidesLocked ? '解锁参考线' : '锁定参考线', run: () => setGuidesLocked(!guidesLocked)},
      {label: '清除全部参考线', enabled: !guidesLocked, run: clearGuides},
    ];
    menu.open(event, guide.axis === 'h' ? '水平参考线' : '垂直参考线', items);
  }

  // Ruler pointer events
  topCanvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || guidesLocked) return;
    event.preventDefault();
    event.stopPropagation();
    const m = docMetrics();
    if (!m) return;
    const [, dy] = clientToDoc(m, event.clientX, event.clientY);
    startGuideDrag(event, {id: crypto.randomUUID(), axis: 'h', pos: dy}, true);
  }, {signal});

  leftCanvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || guidesLocked) return;
    event.preventDefault();
    event.stopPropagation();
    const m = docMetrics();
    if (!m) return;
    const [dx] = clientToDoc(m, event.clientX, event.clientY);
    startGuideDrag(event, {id: crypto.randomUUID(), axis: 'v', pos: dx}, true);
  }, {signal});

  corner.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.detail >= 2) {
      resetOrigin();
      return;
    }
    startOriginDrag(event);
  }, {signal});

  corner.addEventListener('dblclick', event => {
    event.preventDefault();
    event.stopPropagation();
    resetOrigin();
  }, {signal});

  for (const target of [topCanvas, leftCanvas, corner]) {
    target.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      openRulerContextMenu(event);
    }, {signal});
  }

  // Track pointer across stage for live PS ruler cursor markers
  stage.addEventListener('pointermove', event => {
    if (!visible || !hasDoc) return;
    const rect = stage.getBoundingClientRect();
    cursorStage = [event.clientX - rect.left, event.clientY - rect.top];
    schedulePaint(true);
  }, {passive: true, signal});

  stage.addEventListener('pointerleave', () => {
    if (!cursorStage || drag) return;
    cursorStage = null;
    schedulePaint(true);
  }, {passive: true, signal});

  function setVisible(next) {
    const val = !!next;
    if (visible === val) return;
    visible = val;
    if (!visible) cursorStage = null;
    persist();
    paintNow();
  }

  function setGuidesVisible(next) {
    const val = !!next;
    if (guidesVisible === val) return;
    guidesVisible = val;
    persist();
    paintNow();
  }

  function setGuidesLocked(next) {
    const val = !!next;
    if (guidesLocked === val) return;
    guidesLocked = val;
    persist();
    paintNow();
  }

  function setUnit(next) {
    const val = next === 'percent' ? 'percent' : 'px';
    if (unit === val) return;
    unit = val;
    persist();
    paintNow();
  }

  function getState() {
    docGuides();
    boardOrigin();
    return {visible, guidesVisible, guidesLocked, unit, originsByDoc: Object.fromEntries(origins), guidesByDoc: boards.serialize()};
  }

  return {
    get visible() { return visible; },
    get guidesVisible() { return guidesVisible; },
    get guidesLocked() { return guidesLocked; },
    get unit() { return unit; },
    setVisible,
    setGuidesVisible,
    setGuidesLocked,
    setUnit,
    rememberPoint(at) { lastPointer = {id: getDocumentId?.(), at}; },
    snapTargets, openMoveGuides, bindTrigger: trigger => menu.bindTrigger(trigger),
    resetOrigin,
    clearGuides,
    addCenterGuides,
    layout: schedulePaint,
    sync() {
      if (drag && drag.board !== getDocumentId?.()) cancelDrag();
      schedulePaint();
    },
    cancelDrag,
    isDragging: () => !!drag,
    getState,
    dispose() {
      if (rafId !== null) cancelAnimationFrame(rafId);
      menu.dispose();
      root.remove();
      guidesLayer.remove();
      originGuide.remove();
      readout.remove();
    },
  };
}
