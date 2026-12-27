import {studio} from './studio-runtime.mjs';
import * as THREE from 'three';
import {solidStudioGLSL} from './viewport-solid.mjs';
import {viewportGridFade} from './uv-selection-geometry.mjs';

// Reconstruct a world-space plane per pixel. Helpers then retain their extent
// while the model keeps its narrow, high precision depth range.
const planeUniforms = `
  varying vec2 vPlaneNdc;
  uniform mat4 planeInverseProjection;
  uniform mat4 planeCameraWorld;
  uniform mat4 planeViewProjection;
  uniform vec3 planeEye;
  uniform float planeNear;
  uniform bool planeOrthographic;
  uniform float planeHeight;
`;

const viewRay = `
  vec4 planeNearPoint = planeInverseProjection * vec4(vPlaneNdc, -1.0, 1.0);
  vec4 planeFarPoint = planeInverseProjection * vec4(vPlaneNdc, 1.0, 1.0);
  vec3 planeStart = (planeCameraWorld * vec4(planeNearPoint.xyz / planeNearPoint.w, 1.0)).xyz;
  vec3 planeEnd = (planeCameraWorld * vec4(planeFarPoint.xyz / planeFarPoint.w, 1.0)).xyz;
  vec3 planeRay = normalize(planeEnd - planeStart);
  vec3 planeOrigin = planeOrthographic ? planeStart - planeRay * planeNear : planeEye;
`;

const intersectPlane = `${viewRay}
  if (abs(planeRay.y) < 0.00001) discard;
  float planeDistance = (planeHeight - planeOrigin.y) / planeRay.y;
  if (planeDistance <= 0.0) discard;
  vec3 planePoint = planeOrigin + planeRay * planeDistance;
  vec4 planeClip = planeViewProjection * vec4(planePoint, 1.0);
  gl_FragDepth = clamp(planeClip.z / planeClip.w * 0.5 + 0.5, 0.0, 1.0);
`;

function uniforms() {
  return {
    planeInverseProjection: {value: new THREE.Matrix4()},
    planeCameraWorld: {value: new THREE.Matrix4()},
    planeViewProjection: {value: new THREE.Matrix4()},
    planeEye: {value: new THREE.Vector3()},
    planeNear: {value: 0},
    planeOrthographic: {value: false},
    planeHeight: {value: 0}
  };
}

function updateCamera(values, camera, height) {
  values.planeInverseProjection.value.copy(camera.projectionMatrixInverse);
  values.planeCameraWorld.value.copy(camera.matrixWorld);
  values.planeViewProjection.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  values.planeEye.value.setFromMatrixPosition(camera.matrixWorld);
  values.planeNear.value = camera.near;
  values.planeOrthographic.value = !!camera.isOrthographicCamera;
  values.planeHeight.value = height;
}

// Three uses Y-up. For a face-on orthographic view the grid is a background
// overlay. For a free orthographic view it intersects the scene at world Y=0.
const orthoGridPlane = `
  uniform vec3 gridTarget;
  uniform float gridSpan;
  uniform float gridPixel;
  vec2 orthoCoordinates(vec3 origin, vec3 ray, out vec3 horizontal, out vec3 vertical, out float fade) {
    vec3 normal = vec3(0.0, 1.0, 0.0);
    horizontal = vec3(1.0, 0.0, 0.0);
    vertical = vec3(0.0, 0.0, 1.0);
    bool aligned = length(ray.xz) < 0.00001;
    if (length(ray.yz) < 0.00001) {
      normal = horizontal; horizontal = vertical; vertical = vec3(0.0, 1.0, 0.0); aligned = true;
    } else if (length(ray.xy) < 0.00001) {
      normal = vertical; vertical = vec3(0.0, 1.0, 0.0); aligned = true;
    }
    float angle = dot(normal, ray);
    if (abs(angle) < 0.000001) discard;
    vec3 point = origin - ray * (dot(origin, normal) / angle);
    fade = 1.0;
    gl_FragDepth = 1.0;
    if (!aligned) {
      vec4 clip = planeViewProjection * vec4(point, 1.0);
      gl_FragDepth = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
      // Model depth clipping is intentionally tight. Fade the overlay over a
      // separate view-relative range so its extent follows zoom and panning.
      float depth = abs(dot(point - gridTarget, ray)) / gridSpan;
      fade = (1.0 - pow(1.0 - abs(angle), 4.0)) * (1.0 - smoothstep(2.0, 4.0, depth));
    }
    return vec2(dot(point, horizontal), dot(point, vertical));
  }
`;

function overlayUniforms() {
  return {...uniforms(), gridTarget:{value:new THREE.Vector3()}, gridSpan:{value:1}, gridPixel:{value:1}};
}

function updateOverlay(values, renderer, camera, height, target) {
  updateCamera(values, camera, height);
  if (!camera.isOrthographicCamera) return;
  values.gridSpan.value = (camera.top - camera.bottom) / camera.zoom;
  values.gridPixel.value = values.gridSpan.value / Math.max(1, renderer.domElement.clientHeight);
  if (target) values.gridTarget.value.copy(target);
}

export function createSolidGroundMaterial(){
  const values=uniforms();
  const material=new THREE.ShaderMaterial({
    uniforms:values,toneMapped:false,
    vertexShader:`varying vec2 vPlaneNdc;
      void main(){vPlaneNdc=position.xy;gl_Position=vec4(position.xy,0.0,1.0);}`,
    fragmentShader:planeUniforms+solidStudioGLSL+`
      void main(){
        ${intersectPlane}
        vec3 n=mat3(viewMatrix)*vec3(0.0,planeRay.y < 0.0 ? 1.0 : -1.0,0.0);
        gl_FragColor=vec4(solidStudio(n,-mat3(viewMatrix)*planeRay),1.0);
        #include <colorspace_fragment>
      }`
  });
  material.onBeforeRender=(_renderer,_scene,camera,_geometry,object)=>updateCamera(values,camera,object.userData.height||0);
  return material;
}

export function createInfiniteGround() {
  const values = uniforms();
  const material = new THREE.MeshStandardMaterial({roughness: .7, side: THREE.DoubleSide});
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, values);
    shader.vertexShader = 'varying vec2 vPlaneNdc;\n' + shader.vertexShader.replace(
      '#include <project_vertex>',
      '#include <project_vertex>\nvPlaneNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0);'
    );
    // Stock PBR lighting, reflection and shadows use the reconstructed point.
    const normalDeclarations = THREE.ShaderChunk.normal_pars_fragment.replace('varying vec3 vNormal;', 'vec3 vNormal;');
    const shadowDeclarations = THREE.ShaderChunk.shadowmap_pars_fragment.replaceAll('varying vec4', 'vec4');
    shader.fragmentShader = planeUniforms + `
      #if NUM_DIR_LIGHT_SHADOWS > 0
        uniform mat4 directionalShadowMatrix[NUM_DIR_LIGHT_SHADOWS];
      #endif
    ` + shader.fragmentShader
      .replace('varying vec3 vViewPosition;', 'vec3 vViewPosition;')
      .replace('#include <normal_pars_fragment>', normalDeclarations)
      .replace('#include <shadowmap_pars_fragment>', shadowDeclarations)
      .replace('void main() {', `void main() {
        ${intersectPlane}
        vViewPosition = -(viewMatrix * vec4(planePoint, 1.0)).xyz;
        vNormal = normalize(mat3(viewMatrix) * vec3(0.0, planeRay.y < 0.0 ? 1.0 : -1.0, 0.0));
        #if NUM_DIR_LIGHT_SHADOWS > 0
          #pragma unroll_loop_start
          for (int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i++) {
            vDirectionalShadowCoord[i] = directionalShadowMatrix[i] * vec4(planePoint, 1.0);
          }
          #pragma unroll_loop_end
        #endif
      `);
  };
  material.customProgramCacheKey = () => 'arachne-infinite-ground-v1';
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.name = 'Viewport ground';
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.raycast = () => {};
  mesh.onBeforeRender = (renderer, scene, camera) => updateCamera(values, camera, mesh.userData.height || 0);
  return mesh;
}

export function createInfiniteGrid(getTarget) {
  const color = new THREE.Color('#858585'), renderColor = new THREE.Color('#cccccc');
  const values = {
    ...overlayUniforms(),
    gridStep: {value: 1},
    gridFade: {value: 100},
    gridCenter: {value: new THREE.Vector2()},
    gridColor: {value: color},
    wireGrid: {value: false}
  };
  const material = new THREE.ShaderMaterial({
    uniforms: values,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    vertexShader: `varying vec2 vPlaneNdc;
      void main() { vPlaneNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `${planeUniforms}
      ${orthoGridPlane}
      uniform float gridStep;
      uniform float gridFade;
      uniform vec2 gridCenter;
      uniform vec3 gridColor;
      uniform bool wireGrid;
      float lines(vec2 point) {
        vec2 footprint = max(fwidth(point), vec2(0.00001));
        vec2 distanceToLine = abs(fract(point - 0.5) - 0.5) / footprint;
        return 1.0 - min(min(distanceToLine.x, distanceToLine.y), 1.0);
      }
      float orthoLines(vec2 point) {
        vec2 footprint = max(fwidth(point), vec2(0.000001));
        vec2 offset = abs(fract(point + 0.5) - 0.5) / footprint;
        vec2 coverage = (1.0 - smoothstep(vec2(0.0), vec2(1.0), offset)) *
                        (1.0 - smoothstep(vec2(0.25), vec2(0.5), footprint));
        return max(coverage.x, coverage.y);
      }
      void main() {
        if (planeOrthographic) {
          ${viewRay}
          vec3 u, v; float fade;
          vec2 xy = orthoCoordinates(planeStart, -planeCameraWorld[2].xyz, u, v, fade);
          float resolution = max(gridPixel * 4.0, 1e-10);
          float stepSize = pow(10.0, ceil(log(resolution) / log(10.0)));
          float blend = 1.0 - smoothstep(stepSize * 0.1, stepSize, resolution);
          vec2 p = xy / stepSize;
          float alpha = max(orthoLines(p) * 0.23 * blend,
                            max(orthoLines(p * 0.1) * (0.23 + 0.12 * blend), orthoLines(p * 0.01) * 0.35));
          gl_FragColor = vec4(gridColor, alpha * fade);
          #include <colorspace_fragment>
          return;
        }
        ${intersectPlane}
        vec2 point = planePoint.xz / gridStep;
        float minor = lines(point);
        float major = lines(point / 10.0);
        float fade = 1.0 - smoothstep(gridFade * 0.35, gridFade, distance(planePoint.xz, gridCenter));
        float horizon = smoothstep(0.01, 0.12, abs(planeRay.y));
        float footprint = max(fwidth(point).x, fwidth(point).y);
        float alpha = max(minor * 0.09 * (1.0 - smoothstep(0.5, 1.5, footprint)), major * 0.14) * fade * horizon;
        if (wireGrid) {
          // A one-unit world grid, coarsened by decades as its lines converge.
          float level = max(0.0, log(max(footprint * 10.0, 1.0)) / log(10.0));
          vec2 scaled = point / pow(10.0, floor(level));
          alpha = max(lines(scaled) * (1.0 - fract(level)) * 0.45, lines(scaled / 10.0) * 0.55);
          alpha *= fade * horizon;
        }
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(gridColor, alpha);
        #include <colorspace_fragment>
      }`
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.name = 'Viewport grid';
  mesh.frustumCulled = false;
  // Opaque meshes already wrote depth; blended meshes must composite over the grid.
  mesh.renderOrder = -1;
  mesh.raycast = () => {};
  mesh.onBeforeRender = (renderer, scene, camera) => {
    const wire=mesh.userData.wireframe===true;
    values.wireGrid.value=wire;
    updateOverlay(values, renderer, camera, wire?0:mesh.userData.height || 0, getTarget?.());
    if(mesh.userData.preferenceGrid!==studio.grid){
      color.set(studio.grid);mesh.userData.preferenceGrid=studio.grid;
    }
    values.gridColor.value = mesh.userData.overRender ? renderColor : color;
    const radius = mesh.userData.radius || 1;
    values.gridStep.value = wire?1:mesh.userData.step ?? .1;
    values.gridFade.value = viewportGridFade(radius, values.planeEye.value.y, values.planeHeight.value);
    values.gridCenter.value.set(mesh.userData.center?.[0] || 0, mesh.userData.center?.[2] || 0);
  };
  return mesh;
}

export function createWorldAxes(getTarget) {
  const values = {
    ...overlayUniforms(),
    xColor: {value: new THREE.Color('#ff3352')},
    yColor: {value: new THREE.Color('#8bdc00')},
    zColor: {value: new THREE.Color('#2890ff')}
  };
  const material = new THREE.ShaderMaterial({
    uniforms: values, transparent: true, depthWrite: false, toneMapped: false,
    vertexShader: `varying vec2 vPlaneNdc;
      void main() { vPlaneNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `${planeUniforms}
      ${orthoGridPlane}
      uniform vec3 xColor;
      uniform vec3 yColor;
      uniform vec3 zColor;
      // In the plane perpendicular to each axis, the axis projects to (0,0).
      // Return its pixel coverage and the depth along the viewing ray.
      vec2 sampleAxis(vec2 origin, vec2 ray) {
        float side = origin.x * ray.y - origin.y * ray.x;
        float pixel = fwidth(side);
        float t = -dot(origin, ray) / max(dot(ray, ray), 1e-16);
        float coverage = 1.0 - clamp(abs(side) / max(pixel, 1e-16), 0.0, 1.0);
        return vec2(pixel > 0.0 && t > 0.0 ? coverage : 0.0, t);
      }
      void main() {
        ${viewRay}
        if (planeOrthographic) {
          vec3 u, v; float fade;
          vec2 xy = orthoCoordinates(planeStart, -planeCameraWorld[2].xyz, u, v, fade);
          vec2 coverage = 1.0 - smoothstep(vec2(0.0), vec2(1.0), abs(xy) / max(fwidth(xy),vec2(1e-10)));
          vec3 axis = coverage.y > coverage.x ? u : v;
          float opacity = max(coverage.x,coverage.y) * fade;
          if (opacity < 0.002) discard;
          gl_FragColor = vec4(axis.x * xColor + axis.z * yColor + axis.y * zColor, opacity);
          #include <colorspace_fragment>
          return;
        }
        vec2 x = sampleAxis(planeOrigin.yz, planeRay.yz);
        vec2 y = sampleAxis(planeOrigin.xy, planeRay.xy); // Blender Y runs along Three's Z.
        float coverage = max(x.x, y.x);
        if (coverage < 0.002) discard;
        bool useX = x.x > y.x || (x.x == y.x && x.y < y.y);
        vec3 point = planeOrigin + planeRay * (useX ? x.y : y.y);
        vec4 clip = planeViewProjection * vec4(point, 1.0);
        gl_FragDepth = clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0);
        gl_FragColor = vec4(useX ? xColor : yColor, coverage);
        #include <colorspace_fragment>
      }`
  });
  const axes = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  axes.name = 'World axes';
  axes.frustumCulled = false;
  axes.renderOrder = -0.5;
  axes.raycast = () => {};
  axes.onBeforeRender = (renderer, _scene, camera) => updateOverlay(values, renderer, camera, 0, getTarget?.());
  return axes;
}
