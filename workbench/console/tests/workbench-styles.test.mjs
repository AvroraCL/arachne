import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {workbenchStyles} from '../scripts/workbench-styles.mjs';

test('desktop bundle preserves the web stylesheet order including the free board layout',async()=>{
  const {styles,page,css}=await workbenchStyles(path.resolve(import.meta.dirname,'../public'));
  assert.equal(styles.length,new Set(styles).size);
  assert.equal(page.match(/href="\/workbench-start.css"/g)?.length,1);
  assert.doesNotMatch(page,/href="\/drawing-board-space.css"/);
  const boards=css.indexOf('.board-overview .board-modes{');
  assert.ok(boards>=0&&boards<css.indexOf('.document-editor{display:grid'));
});
