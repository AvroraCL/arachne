import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';

const publicDir=path.resolve(import.meta.dirname,'../public');
const readCss=name=>fs.readFile(path.join(publicDir,name),'utf8');

test('global scrollbar theme avoids disabling webkit custom scrollbars in Chromium',async()=>{
  const theme=await readCss('workspace-theme.css');
  assert.match(theme,/@supports\s+selector\(::-webkit-scrollbar\)/);
  assert.match(theme,/@supports\s+not\s+selector\(::-webkit-scrollbar\)/);
  assert.match(theme,/::-webkit-scrollbar-thumb\s*\{[^}]*background-clip:\s*content-box/);
});

test('vertical workspace panels and outliner reserve stable scrollbar gutters without layout shift',async()=>{
  const [area,chrome,imageDocs]=await Promise.all([
    readCss('area-workspace.css'),
    readCss('paint-chrome.css'),
    readCss('image-documents.css')
  ]);
  assert.match(area,/\.editor-scroll\{[^}]*scrollbar-gutter:stable/);
  assert.match(area,/\.property-editor-scroll\{[^}]*scrollbar-gutter:stable/);
  assert.match(area,/\.area-content>\[data-panel\]>\.dock-content\{[^}]*scrollbar-gutter:stable/);
  assert.match(chrome,/#workspace \.editor-scene-list\{[^}]*scrollbar-gutter:stable/);
  assert.doesNotMatch(chrome,/#workspace \.editor-scene-list\{[^}]*scrollbar-gutter:auto/);
  assert.match(imageDocs,/\.domain-material-pane>\[data-panel\]>\.dock-content\{[^}]*scrollbar-gutter:stable/);
  assert.match(imageDocs,/\.texture-set-body\{[^}]*scrollbar-gutter:stable/);
  // Narrow icon rails should hide scrollbars cleanly instead of squeezing centered icons.
  assert.match(area,/\.property-editor-rail\{[^}]*scrollbar-width:none/);
  assert.match(imageDocs,/\.document-tool-list\{[^}]*scrollbar-width:none/);
});

test('slider edit inputs match their field height and override inspector input minimums',async()=>{
  const [rangeCss,propsCss,responsiveCss]=await Promise.all([
    readCss('workspace-range.css'),
    readCss('paint-properties.css'),
    readCss('paint-responsive.css')
  ]);
  assert.match(rangeCss,/workspace-range-editor\{[^}]*min-height:0!important/);
  assert.match(rangeCss,/workspace-range-editor\{[^}]*height:100%!important/);
  assert.match(propsCss,/\.property-channel \.workspace-range-field\{[^}]*--paint-control-height:26px/);
  assert.match(responsiveCss,/\.property-channel \.workspace-range-field\{[^}]*--paint-control-height:25px/);
});

test('SP-style material channel texture slots align left and keep map actions inline',async()=>{
  const [propsCss,chromeCss,uiJs]=await Promise.all([
    readCss('paint-properties.css'),
    readCss('paint-chrome.css'),
    fs.readFile(path.join(publicDir,'paint-ui.mjs'),'utf8')
  ]);
  assert.match(propsCss,/\.property-slot-card>button\.property-image-slot\{[^}]*justify-content:flex-start/);
  assert.match(chromeCss,/\.property-slot-card>button\.property-image-slot\{[^}]*justify-content:flex-start/);
  assert.match(uiJs,/function propertySlotCard\(/);
  assert.match(uiJs,/property-slot-clear/);
  assert.match(uiJs,/property-channel-uniform/);
});

test('layer mask thumbnails, folder badges, and checkboxes avoid chalky wireframes and odd-pixel scaling',async()=>{
  const [chromeCss,metricsCss,iconsJs,uiJs]=await Promise.all([
    readCss('paint-chrome.css'),
    readCss('paint-metrics.css'),
    fs.readFile(path.join(publicDir,'workspace-icons.mjs'),'utf8'),
    fs.readFile(path.join(publicDir,'paint-ui.mjs'),'utf8')
  ]);
  assert.match(chromeCss,/#workspace #layers \.layer-mask canvas\{[^}]*border:0;[^}]*background:#141414/);
  assert.doesNotMatch(chromeCss,/#workspace #layers \.layer-mask canvas\{[^}]*#ffffff18/);
  assert.match(chromeCss,/#workspace #layers \.layer-thumb\.folder-thumb\{[^}]*linear-gradient/);
  assert.match(iconsJs,/folderThumb:/);
  assert.match(uiJs,/workspaceIcons\.folderThumb/);
  assert.match(chromeCss,/center\/12px 12px no-repeat/);
  assert.match(metricsCss,/input\[type=checkbox\]\{width:14px;height:14px;flex:none\}/);
});
