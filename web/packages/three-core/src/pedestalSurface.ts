/** @fileoverview 底座表面的同心刻度光环与径向渐隐地网。 */
import * as THREE from 'three'

const VERTEX = `
varying vec2 vPlane;
void main() {
  vPlane = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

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

/** 同心光轨与分度刻线共用一圈几何。 */
export function createPedestalRing(color: THREE.Color): THREE.Mesh {
  const ring = surface(new THREE.RingGeometry(0.88, 1, 128), color, RING)
  ring.name = 'twin-pedestal-ring'
  return ring
}

/** 地网在光圈内淡出，缩小时先滤掉过密的细格。 */
export function createPedestalGrid(color: THREE.Color): THREE.Mesh {
  const grid = surface(new THREE.CircleGeometry(1, 96), color, GRID)
  grid.name = 'twin-pedestal-grid'
  return grid
}
