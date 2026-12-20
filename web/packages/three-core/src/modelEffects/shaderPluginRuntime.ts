/** @fileoverview 受限着色器插件运行时，按配置组装几何体、着色器材质与参数绑定。 */
import * as THREE from 'three'

import type {
  EffectFrameState,
  EffectPluginContext,
  EffectPluginRuntimeInstance,
} from './pluginTypes'

/** 通用键值记录对象类型。 */
type Rec = Record<string, unknown>

/** 单个着色器统一变量绑定定义。 */
interface ShaderUniformBinding {
  readonly name: string
  readonly type: 'float' | 'int' | 'vec2' | 'vec3' | 'color' | 'bool'
  readonly source: string
  readonly defaultValue: unknown
  readonly min?: number
  readonly max?: number
  readonly normalize?: boolean
}

/** 解析后的着色器插件配置规格。 */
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

/**
 * 判断值是否为非数组普通对象。
 * @param v 待检测值
 */
function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * 解析配置占位符引用，非引用值原样返回。
 * @param val 待解析值
 * @param config 当前配置对象
 */
function resolveToken(
  val: unknown,
  config: Readonly<Record<string, unknown>>,
): unknown {
  if (typeof val === 'string' && val.startsWith('$config.')) {
    return config[val.slice('$config.'.length)]
  }
  return val
}

/**
 * 从值或配置引用中读取有限数值。
 * @param val 原始值或引用
 * @param config 当前配置对象
 * @param fallback 默认数值
 */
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

/**
 * 从值或配置引用中读取三维数值元组。
 * @param val 原始值或引用
 * @param config 当前配置对象
 * @param fallback 默认三维元组
 */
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

/**
 * 解析材质混合模式。
 * @param raw 原始混合模式标识
 */
function parseBlending(raw: unknown): THREE.Blending {
  return raw === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending
}

/**
 * 解析材质渲染面设置。
 * @param raw 原始面朝向标识
 */
function parseSide(raw: unknown): THREE.Side {
  if (raw === 'front') return THREE.FrontSide
  if (raw === 'back') return THREE.BackSide
  return THREE.DoubleSide
}

/**
 * 解析统一变量数据类型。
 * @param raw 原始类型标识
 */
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

/**
 * 解析着色器统一变量绑定列表。
 * @param raw 原始绑定映射对象
 */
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

/**
 * 解析并校验着色器插件配置文件。
 * @param raw 原始配置对象
 */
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

/** 几何体构建器函数类型。 */
type GeomBuilder = (
  g: Rec,
  cfg: Readonly<Record<string, unknown>>,
  size: readonly [number, number, number],
  seg: number,
) => THREE.BufferGeometry

// 支持的白名单几何体构建器映射表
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

/**
 * 根据着色器插件配置创建对应几何体。
 * @param spec 着色器配置规格
 * @param cfg 当前配置对象
 */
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

/**
 * 解析管状几何体的三维路径点列表。
 * @param raw 原始点列表或配置引用
 * @param cfg 当前配置对象
 */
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

/**
 * 解析统一变量绑定引用的运行时变量键名。
 * @param token 变量令牌
 * @param config 当前配置对象
 */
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

/**
 * 计算单个统一变量绑定在当前帧的源值。
 * @param binding 变量绑定定义
 * @param config 当前配置对象
 * @param readVar 变量读取函数
 */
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

/**
 * 根据绑定类型创建统一变量的初始值对象。
 * @param binding 变量绑定定义
 */
function createInitialUniformValue(binding: ShaderUniformBinding): unknown {
  if (binding.type === 'color') return new THREE.Color('#00d2ff')
  if (binding.type === 'vec2') return new THREE.Vector2(0, 0)
  if (binding.type === 'vec3') return new THREE.Vector3(0, 0, 0)
  if (binding.type === 'bool') return false
  return 0
}

/**
 * 将任意值转换为有限浮点数，无效时返回零。
 * @param value 待转换值
 */
function safeFloat(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/**
 * 将数组值写入二维或三维向量统一变量。
 * @param target 目标向量对象
 * @param value 输入数值数组
 */
function assignVectorUniform(target: unknown, value: unknown): void {
  if (!Array.isArray(value)) return
  if (target instanceof THREE.Vector2 && value.length >= 2) {
    target.set(safeFloat(value[0]), safeFloat(value[1]))
  } else if (target instanceof THREE.Vector3 && value.length >= 3) {
    target.set(safeFloat(value[0]), safeFloat(value[1]), safeFloat(value[2]))
  }
}

/**
 * 按绑定范围对数值型统一变量执行归一化或限幅。
 * @param raw 原始数值
 * @param binding 变量绑定定义
 */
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

/**
 * 将解析后的源值写入着色器统一变量对象。
 * @param uniform 目标统一变量条目
 * @param binding 变量绑定定义
 * @param value 最新源值
 */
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

/**
 * 将配置中的位移、旋转与缩放应用到网格对象。
 * @param mesh 目标网格对象
 * @param spec 着色器配置规格
 * @param cfg 当前配置对象
 */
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

/** 受限着色器插件的运行时实例实现。 */
class ShaderPluginInstance implements EffectPluginRuntimeInstance {
  private readonly uniforms: Record<string, THREE.IUniform<unknown>>
  private mesh: THREE.Mesh | null = null
  private material: THREE.ShaderMaterial | null = null
  private activeConfig: Readonly<Record<string, unknown>> = {}

  /**
   * 根据规格与着色器源码初始化插件实例。
   * @param spec 着色器配置规格
   * @param vertSrc 顶点着色器源码
   * @param fragSrc 片元着色器源码
   */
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

  /**
   * 同步全部绑定统一变量的最新数值。
   * @param readVar 变量读取函数
   */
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

  /**
   * 按最新配置重建几何体并同步网格变换与参数。
   * @param ctx 插件运行上下文
   * @param nextConfig 最新配置对象
   */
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

  /**
   * 挂载着色器插件并构建初始网格。
   * @param ctx 插件运行上下文
   */
  mount(ctx: EffectPluginContext): void {
    this.rebuild(ctx, ctx.config)
  }

  /**
   * 热更新插件配置并重建几何与参数。
   * @param ctx 插件运行上下文
   * @param nextConfig 最新配置对象
   */
  applyConfig(
    ctx: EffectPluginContext,
    nextConfig: Readonly<Record<string, unknown>>,
  ): void {
    this.rebuild(ctx, nextConfig)
  }

  /**
   * 更新内置时间与缩放统一变量并同步业务绑定值。
   * @param _ctx 插件运行上下文
   * @param frame 帧状态快照
   */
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

  /** 销毁插件网格与着色器材质。 */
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

/**
 * 加载着色器插件配置与源码并返回运行时实例。
 * @param ctx 插件运行上下文
 * @param entryFile 插件入口配置文件路径
 */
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
