/** @fileoverview 底座表面网格构建工具，提供同心刻度光环与径向渐隐地网。 */
import * as THREE from 'three'

// 底座平面顶点着色器源码
const VERTEX = `
varying vec2 vPlane;
void main() {
  vPlane = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

// 同心刻度光环片元覆盖率函数源码
const RING = `
float coverage(vec2 p) {
  float radius = length(p);
  float pixel = max(fwidth(radius), 0.0001);
  float outline = 1.0 - smoothstep(0.002, 0.002 + pixel, abs(radius - 0.989));
  float inner = 1.0 - smoothstep(0.001, 0.001 + pixel, abs(radius - 0.904));
  float angle = atan(p.y, p.x);
  float marks = cos(angle * 72.0);
  float tick = smoothstep(0.88 - min(fwidth(marks), 0.5), 0.97, marks);
  float major = smoothstep(0.91, 0.99, cos(angle * 12.0));
  float start = mix(0.961, 0.93, major);
  float bar = smoothstep(start - pixel, start, radius)
            * (1.0 - smoothstep(0.978, 0.978 + pixel, radius));
  float halo = 1.0 - smoothstep(0.0, 0.033, abs(radius - 0.984));
  return 0.79 * outline + 0.36 * inner + tick * bar * 0.76 + 0.14 * halo;
}
`

// 径向渐隐地网片元覆盖率函数源码
const GRID = `
float lines(vec2 cell) {
  vec2 width = max(fwidth(cell), vec2(0.0001));
  vec2 nearest = abs(fract(cell + 0.5) - 0.5) / width;
  vec2 coverage = (1.0 - smoothstep(vec2(0.0), vec2(1.05), nearest))
                * (1.0 - smoothstep(vec2(0.25), vec2(0.7), width));
  return max(coverage.x, coverage.y);
}
float coverage(vec2 p) {
  float edge = 1.0 - smoothstep(0.64, 0.99, length(p));
  return (0.16 * lines(p * 20.0) + 0.24 * lines(p * 5.0)) * edge;
}
`

/**
 * 使用指定几何体、颜色与图案片段构建底座表面网格。
 * @param geometry 平面几何体
 * @param color 图案基础颜色
 * @param pattern 覆盖率着色器代码片段
 */
function surface(
  geometry: THREE.BufferGeometry,
  color: THREE.Color,
  pattern: string,
): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color } },
    vertexShader: VERTEX,
    fragmentShader: `
      uniform vec3 uColor;
      varying vec2 vPlane;
      ${pattern}
      void main() {
        gl_FragColor = vec4(uColor, clamp(coverage(vPlane), 0.0, 1.0));
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    toneMapped: false,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.rotation.x = -Math.PI / 2
  return mesh
}

/**
 * 创建底座外圈同心刻度光环网格。
 * @param color 光环颜色
 */
export function createPedestalRing(color: THREE.Color): THREE.Mesh {
  const ring = surface(new THREE.RingGeometry(0.88, 1, 128), color, RING)
  ring.name = 'twin-pedestal-ring'
  return ring
}

/**
 * 创建底座内部径向渐隐地网网格。
 * @param color 地网颜色
 */
export function createPedestalGrid(color: THREE.Color): THREE.Mesh {
  const grid = surface(new THREE.CircleGeometry(1, 96), color, GRID)
  grid.name = 'twin-pedestal-grid'
  return grid
}
