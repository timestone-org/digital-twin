/**
 * @fileoverview 受限 GLSL 着色器插件运行时（runtime="shader"）。
 * 无需执行任何 JS：按 `shader.json` 组装白名单几何体与自定义 GLSL ShaderMaterial，
 * 并把 `$config.*` 与 `$var.*` 自动绑定到 uniforms。
 */
import * as THREE from 'three'

import type {
  EffectFrameState,
  EffectPluginContext,
  EffectPluginRuntimeInstance,
} from './pluginTypes'

type Rec = Record<string, unknown>

interface ShaderUniformBinding {
  readonly name: string
  readonly type: 'float' | 'int' | 'vec2' | 'vec3' | 'color' | 'bool'
  readonly source: string
  readonly defaultValue: unknown
  readonly min?: number
  readonly max?: number
  readonly normalize?: boolean
}

interface ParsedShaderSpec {
  readonly geometryKind: string
  readonly geometryRaw: Rec
  readonly transformRaw: Rec
  readonly vertexShaderPath: string
  readonly fragmentShaderPath: string
  readonly transparent: boolean
  readonly depthWrite: boolean
  readonly blending: THREE.Blending
  readonly side: THREE.Side
  readonly uniforms: readonly ShaderUniformBinding[]
}

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function resolveToken(
  val: unknown,
  config: Readonly<Record<string, unknown>>,
): unknown {
  if (typeof val === 'string' && val.startsWith('$config.')) {
    return config[val.slice('$config.'.length)]
  }
  return val
}

function readNum(
  val: unknown,
  config: Readonly<Record<string, unknown>>,
  fallback: number,
): number {
  const resolved = resolveToken(val, config)
  return typeof resolved === 'number' && Number.isFinite(resolved)
    ? resolved
    : fallback
}

function readVec3(
  val: unknown,
  config: Readonly<Record<string, unknown>>,
  fallback: readonly [number, number, number],
): [number, number, number] {
  const resolved = resolveToken(val, config)
  if (!Array.isArray(resolved) || resolved.length < 3) {
    return [fallback[0], fallback[1], fallback[2]]
  }
  return [
    readNum(resolved[0], config, fallback[0]),
    readNum(resolved[1], config, fallback[1]),
    readNum(resolved[2], config, fallback[2]),
  ]
}

function parseBlending(raw: unknown): THREE.Blending {
  return raw === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending
}

function parseSide(raw: unknown): THREE.Side {
  if (raw === 'front') return THREE.FrontSide
  if (raw === 'back') return THREE.BackSide
  return THREE.DoubleSide
}

function parseUniformType(raw: unknown): ShaderUniformBinding['type'] {
  if (
    raw === 'int' ||
    raw === 'vec2' ||
    raw === 'vec3' ||
    raw === 'color' ||
    raw === 'bool'
  ) {
    return raw
  }
  return 'float'
}

function parseUniformBindings(raw: unknown): readonly ShaderUniformBinding[] {
  if (!isRec(raw)) return []
  const uniforms: ShaderUniformBinding[] = []
  for (const [name, entry] of Object.entries(raw)) {
    if (!isRec(entry)) continue
    const min =
      typeof entry.min === 'number' && Number.isFinite(entry.min)
        ? entry.min
        : undefined
    const max =
      typeof entry.max === 'number' && Number.isFinite(entry.max)
        ? entry.max
        : undefined
    uniforms.push({
      name,
      type: parseUniformType(entry.type),
      source: typeof entry.source === 'string' ? entry.source.trim() : '',
      defaultValue: entry.default,
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
      ...(entry.normalize === true ? { normalize: true } : {}),
    })
  }
  return uniforms
}

function parseShaderSpec(raw: unknown): ParsedShaderSpec {
  if (!isRec(raw)) throw new Error('shader.json 必须是 JSON 对象')
  const geom = isRec(raw.geometry) ? raw.geometry : {}
  const transform = isRec(raw.transform) ? raw.transform : {}
  const mat = isRec(raw.material) ? raw.material : {}
  const vertexShaderPath =
    typeof mat.vertexShader === 'string' ? mat.vertexShader.trim() : ''
  const fragmentShaderPath =
    typeof mat.fragmentShader === 'string' ? mat.fragmentShader.trim() : ''
  if (vertexShaderPath === '' || fragmentShaderPath === '') {
    throw new Error('shader.json 缺少 vertexShader 或 fragmentShader 路径')
  }
  return {
    geometryKind: typeof geom.kind === 'string' ? geom.kind : 'box',
    geometryRaw: geom,
    transformRaw: transform,
    vertexShaderPath,
    fragmentShaderPath,
    transparent: mat.transparent !== false,
    depthWrite: mat.depthWrite === true,
    blending: parseBlending(mat.blending),
    side: parseSide(mat.side),
    uniforms: parseUniformBindings(raw.uniforms),
  }
}

type GeomBuilder = (
  g: Rec,
  cfg: Readonly<Record<string, unknown>>,
  size: readonly [number, number, number],
  seg: number,
) => THREE.BufferGeometry

const GEOMETRY_BUILDERS: Readonly<Record<string, GeomBuilder>> = {
  box: (_g, _cfg, size) => new THREE.BoxGeometry(size[0], size[1], size[2]),
  cylinder: (g, cfg, size, seg) =>
    new THREE.CylinderGeometry(
      readNum(g.radiusTop ?? g.radius, cfg, size[0] * 0.5),
      readNum(g.radiusBottom ?? g.radius, cfg, size[0] * 0.5),
      readNum(g.height, cfg, size[1]),
      seg,
      1,
      g.openEnded === true,
    ),
  sphere: (g, cfg, size, seg) =>
    new THREE.SphereGeometry(readNum(g.radius, cfg, size[0] * 0.5), seg, seg),
  plane: (_g, _cfg, size) => new THREE.PlaneGeometry(size[0], size[1], 16, 16),
  ring: (g, cfg, size, seg) =>
    new THREE.RingGeometry(
      readNum(g.innerRadius, cfg, size[0] * 0.32),
      readNum(g.outerRadius ?? g.radius, cfg, size[0] * 0.5),
      seg,
    ),
  torus: (g, cfg, size, seg) =>
    new THREE.TorusGeometry(
      readNum(g.radius, cfg, size[0] * 0.5),
      readNum(g.tube, cfg, 0.08),
      16,
      seg,
    ),
  cone: (g, cfg, size, seg) =>
    new THREE.ConeGeometry(
      readNum(g.radius, cfg, size[0] * 0.5),
      readNum(g.height, cfg, size[1]),
      seg,
    ),
  tube: (g, cfg, _size, seg) =>
    new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(buildTubePoints(g.points, cfg)),
      seg,
      readNum(g.radius, cfg, 0.08),
      12,
    ),
}

function buildGeometry(
  spec: ParsedShaderSpec,
  cfg: Readonly<Record<string, unknown>>,
): THREE.BufferGeometry {
  const g = spec.geometryRaw
  const size = readVec3(g.size, cfg, [1.2, 2.0, 1.2])
  const seg = Math.max(
    8,
    Math.round(readNum(g.radialSegments ?? g.segments, cfg, 32)),
  )
  const builder = GEOMETRY_BUILDERS[spec.geometryKind] ?? GEOMETRY_BUILDERS.box
  return builder !== undefined
    ? builder(g, cfg, size, seg)
    : new THREE.BoxGeometry(size[0], size[1], size[2])
}

function buildTubePoints(
  raw: unknown,
  cfg: Readonly<Record<string, unknown>>,
): THREE.Vector3[] {
  const resolved = resolveToken(raw, cfg)
  if (Array.isArray(resolved) && resolved.length >= 2) {
    return resolved.map((pt) => {
      const [x, y, z] = readVec3(pt, cfg, [0, 0, 0])
      return new THREE.Vector3(x, y, z)
    })
  }
  return [new THREE.Vector3(-1, 1, 0), new THREE.Vector3(1, 1, 0)]
}

function resolveVarKey(
  token: string,
  config: Readonly<Record<string, unknown>>,
): string {
  if (token.startsWith('$config.')) {
    const mapped = config[token.slice('$config.'.length)]
    return typeof mapped === 'string' && mapped.trim() !== ''
      ? mapped.trim()
      : ''
  }
  const mapped = config[token]
  return typeof mapped === 'string' && mapped.trim() !== ''
    ? mapped.trim()
    : token
}

function resolveUniformSource(
  binding: ShaderUniformBinding,
  config: Readonly<Record<string, unknown>>,
  readVar: (key: string) => number,
): unknown {
  if (binding.source.startsWith('$config.')) {
    const v = config[binding.source.slice('$config.'.length)]
    return v !== undefined ? v : binding.defaultValue
  }
  if (binding.source.startsWith('$var.')) {
    const varKey = resolveVarKey(binding.source.slice('$var.'.length), config)
    return varKey === '' ? (binding.defaultValue ?? 0) : readVar(varKey)
  }
  return binding.defaultValue
}

function createInitialUniformValue(binding: ShaderUniformBinding): unknown {
  if (binding.type === 'color') return new THREE.Color('#00d2ff')
  if (binding.type === 'vec2') return new THREE.Vector2(0, 0)
  if (binding.type === 'vec3') return new THREE.Vector3(0, 0, 0)
  if (binding.type === 'bool') return false
  return 0
}

function safeFloat(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function assignVectorUniform(target: unknown, value: unknown): void {
  if (!Array.isArray(value)) return
  if (target instanceof THREE.Vector2 && value.length >= 2) {
    target.set(safeFloat(value[0]), safeFloat(value[1]))
  } else if (target instanceof THREE.Vector3 && value.length >= 3) {
    target.set(safeFloat(value[0]), safeFloat(value[1]), safeFloat(value[2]))
  }
}

function scaleNumericUniform(
  raw: number,
  binding: ShaderUniformBinding,
): number {
  if (binding.normalize === true) {
    const lo = binding.min ?? 0
    const hi = binding.max ?? 1
    const span = hi - lo
    if (span === 0) return 0
    return Math.min(1, Math.max(0, (raw - lo) / span))
  }
  let n = raw
  if (binding.min !== undefined && n < binding.min) n = binding.min
  if (binding.max !== undefined && n > binding.max) n = binding.max
  return n
}

function assignUniform(
  uniform: THREE.IUniform<unknown>,
  binding: ShaderUniformBinding,
  value: unknown,
): void {
  if (binding.type === 'color' && uniform.value instanceof THREE.Color) {
    uniform.value.set(typeof value === 'string' ? value : '#00d2ff')
    return
  }
  if (binding.type === 'vec2' || binding.type === 'vec3') {
    assignVectorUniform(uniform.value, value)
    return
  }
  if (binding.type === 'bool') {
    uniform.value = Boolean(value)
    return
  }
  const raw = typeof value === 'number' && Number.isFinite(value) ? value : 0
  const scaled = scaleNumericUniform(raw, binding)
  uniform.value = binding.type === 'int' ? Math.round(scaled) : scaled
}

function applyMeshTransform(
  mesh: THREE.Mesh,
  spec: ParsedShaderSpec,
  cfg: Readonly<Record<string, unknown>>,
): void {
  const pos = readVec3(
    spec.transformRaw.position ?? spec.geometryRaw.position,
    cfg,
    [0, 1.0, 0],
  )
  const rot = readVec3(
    spec.transformRaw.rotation ?? spec.geometryRaw.rotation,
    cfg,
    [0, 0, 0],
  )
  const scale = readVec3(
    spec.transformRaw.scale ?? spec.geometryRaw.scale,
    cfg,
    [1, 1, 1],
  )
  mesh.position.set(pos[0], pos[1], pos[2])
  mesh.rotation.set(
    THREE.MathUtils.degToRad(rot[0]),
    THREE.MathUtils.degToRad(rot[1]),
    THREE.MathUtils.degToRad(rot[2]),
  )
  mesh.scale.set(scale[0], scale[1], scale[2])
}

class ShaderPluginInstance implements EffectPluginRuntimeInstance {
  private readonly uniforms: Record<string, THREE.IUniform<unknown>>
  private mesh: THREE.Mesh | null = null
  private material: THREE.ShaderMaterial | null = null
  private activeConfig: Readonly<Record<string, unknown>> = {}

  constructor(
    private readonly spec: ParsedShaderSpec,
    private readonly vertSrc: string,
    private readonly fragSrc: string,
  ) {
    this.uniforms = {
      uTime: { value: 0 },
      uDelta: { value: 0 },
      uWorldScale: { value: 1 },
      uMotionScale: { value: 1 },
    }
    for (const item of spec.uniforms) {
      this.uniforms[item.name] = { value: createInitialUniformValue(item) }
    }
  }

  private syncUniforms(readVar: (key: string) => number): void {
    for (const item of this.spec.uniforms) {
      const target = this.uniforms[item.name]
      if (target !== undefined) {
        assignUniform(
          target,
          item,
          resolveUniformSource(item, this.activeConfig, readVar),
        )
      }
    }
  }

  private rebuild(
    ctx: EffectPluginContext,
    nextConfig: Readonly<Record<string, unknown>>,
  ): void {
    this.activeConfig = nextConfig
    if (this.mesh !== null) {
      this.mesh.removeFromParent()
      this.mesh.geometry.dispose()
      this.mesh = null
    }
    if (this.material === null) {
      this.material = ctx.track(
        new THREE.ShaderMaterial({
          vertexShader: this.vertSrc,
          fragmentShader: this.fragSrc,
          uniforms: this.uniforms,
          transparent: this.spec.transparent,
          depthWrite: this.spec.depthWrite,
          blending: this.spec.blending,
          side: this.spec.side,
        }),
      )
    }
    const mesh = new THREE.Mesh(
      buildGeometry(this.spec, this.activeConfig),
      this.material,
    )
    mesh.name = `shader-plugin-mesh-${this.spec.geometryKind}`
    applyMeshTransform(mesh, this.spec, this.activeConfig)
    ctx.root.add(mesh)
    this.mesh = mesh
    this.syncUniforms(ctx.readVar)
  }

  mount(ctx: EffectPluginContext): void {
    this.rebuild(ctx, ctx.config)
  }

  applyConfig(
    ctx: EffectPluginContext,
    nextConfig: Readonly<Record<string, unknown>>,
  ): void {
    this.rebuild(ctx, nextConfig)
  }

  update(_ctx: EffectPluginContext, frame: EffectFrameState): void {
    if (this.uniforms.uTime !== undefined)
      this.uniforms.uTime.value = frame.elapsed
    if (this.uniforms.uDelta !== undefined)
      this.uniforms.uDelta.value = frame.dt
    if (this.uniforms.uWorldScale !== undefined)
      this.uniforms.uWorldScale.value = frame.worldScale
    if (this.uniforms.uMotionScale !== undefined)
      this.uniforms.uMotionScale.value = frame.motionScale
    this.syncUniforms(frame.readVar)
  }

  dispose(): void {
    if (this.mesh !== null) {
      this.mesh.removeFromParent()
      this.mesh.geometry.dispose()
      this.mesh = null
    }
    this.material?.dispose()
    this.material = null
  }
}

/** 加载并创建 `runtime="shader"` 插件的运行时实例。 */
export async function loadShaderPlugin(
  ctx: EffectPluginContext,
  entryFile: string,
): Promise<EffectPluginRuntimeInstance> {
  const spec = parseShaderSpec(JSON.parse(await ctx.loadAssetText(entryFile)))
  const [vertSrc, fragSrc] = await Promise.all([
    ctx.loadAssetText(spec.vertexShaderPath),
    ctx.loadAssetText(spec.fragmentShaderPath),
  ])
  return new ShaderPluginInstance(spec, vertSrc, fragSrc)
}
