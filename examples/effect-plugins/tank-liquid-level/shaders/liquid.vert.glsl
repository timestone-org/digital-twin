varying vec2 vUv;
varying vec3 vLocalPos;
varying vec3 vNormalDir;

void main() {
  vUv = uv;
  vLocalPos = position;
  vNormalDir = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
