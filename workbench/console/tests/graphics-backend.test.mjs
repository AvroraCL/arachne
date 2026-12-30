import assert from 'node:assert/strict';
import {test} from 'node:test';
import {graphicsBackend,preferVulkan,verifyVulkan} from '../public/graphics-backend.mjs';

test('report only the backend that provided the context',()=>{
  assert.equal(graphicsBackend('ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)'),'Metal');
  assert.equal(graphicsBackend('ANGLE (AMD, Vulkan 1.3.0, AMD)'),'Vulkan');
  assert.equal(graphicsBackend('ANGLE (Intel, D3D11)'),'Direct3D');
  assert.equal(graphicsBackend('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))'),'Software');
  assert.equal(graphicsBackend('Vulkan 1.3 (llvmpipe)'),'Software');
  assert.equal(graphicsBackend(''),'WebGL2');
  assert.equal(preferVulkan('darwin','vulkan'),false);
  assert.equal(preferVulkan('win32','default'),false);
  assert.equal(preferVulkan('linux'),true);
  assert.equal(preferVulkan('win32','auto'),true);
  assert.equal(preferVulkan('linux','vulkan'),true);
  for(const mode of ['cpu','dx12','metal','unknown'])assert.equal(preferVulkan('win32',mode),false);
});
test('GPU failure and timeouts choose the system fallback',async()=>{
  assert.equal(await verifyVulkan(async()=>{throw Error('context lost');}),false);
  assert.equal(await verifyVulkan(()=>new Promise(()=>{}),10),false);
  assert.equal(await verifyVulkan(async()=>null),false);
  assert.equal(await verifyVulkan(async()=>'Vulkan 1.3'),true);
});
