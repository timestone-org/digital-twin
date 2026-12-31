uniform float uTime;
uniform float uMotionScale;
uniform float uHeight;
uniform vec3 uLiquidColor;
uniform vec3 uAlarmColor;
uniform float uWaveHeight;
uniform float uWaveSpeed;
uniform float uAlarmThreshold;
uniform float uLevel;

varying vec2 vUv;
varying vec3 vLocalPos;
varying vec3 vNormalDir;

void main() {
  float t = uTime * uWaveSpeed * max(0.2, uMotionScale);
  float fill = clamp(uLevel / 100.0, 0.04, 0.96);
  float hNorm = clamp((vLocalPos.y + uHeight * 0.5) / max(0.01, uHeight), 0.0, 1.0);
  float wave = sin(vLocalPos.x * 5.0 + t) * cos(vLocalPos.z * 5.0 - t * 0.7) * uWaveHeight;
  float surface = fill + wave;

  if (hNorm > surface) {
    discard;
  }

  float alarmFlag = smoothstep(uAlarmThreshold - 2.0, uAlarmThreshold + 1.0, uLevel);
  float pulse = 0.55 + 0.45 * sin(uTime * 6.0);
  vec3 baseColor = mix(uLiquidColor, uAlarmColor * (0.95 + 0.35 * pulse), alarmFlag);

  float depthGrad = mix(0.6, 1.2, hNorm / max(0.05, surface));
  float meniscus = smoothstep(surface - 0.05, surface, hNorm);
  float bubbles = smoothstep(0.9, 1.0, sin(vUv.x * 42.0) * sin((hNorm - uTime * 0.18) * 36.0));
  float rim = pow(1.0 - abs(vNormalDir.z), 2.0) * 0.48;

  vec3 finalColor = baseColor * depthGrad + vec3(0.45, 0.92, 1.0) * (meniscus * 0.65 + bubbles * 0.4 + rim);
  float alpha = mix(0.66, 0.94, meniscus + rim * 0.5);
  gl_FragColor = vec4(finalColor, alpha);
}
