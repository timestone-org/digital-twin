/** @fileoverview 模型特效检查器的纯逻辑辅助，包含变量默认值解析、控制规则对齐与推荐视点坐标换算。 */
import type {
  ModelEffectCameraPreset,
  ModelEffectVariable,
} from '@dt/contracts'
import type {
  TwinCamera,
  TwinModelEffectVarControl,
  TwinModelRef,
  Vec3,
} from '@dt/twin-config'

/**
 * 将特效包变量默认值规范为数值。
 * @param spec 特效包变量声明
 */
export function defaultScalarOf(spec: ModelEffectVariable): number {
  if (typeof spec.defaultValue === 'boolean') return spec.defaultValue ? 1 : 0
  if (
    typeof spec.defaultValue === 'number' &&
    Number.isFinite(spec.defaultValue)
  )
    return spec.defaultValue
  const parsed = Number(spec.defaultValue)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 将特效包声明的变量与现有控制规则对齐，保留已有配置并为新变量补齐默认值。
 * @param manifestVars 特效包清单中的变量列表
 * @param existing 当前已有的变量控制规则
 */
export function syncEffectVariableControls(
  manifestVars: readonly ModelEffectVariable[],
  existing: readonly TwinModelEffectVarControl[],
): TwinModelEffectVarControl[] {
  const byKey = new Map(existing.map((item) => [item.key, item]))
  return manifestVars.map((spec) => {
    const kept = byKey.get(spec.key)
    const meta = {
      label: spec.label.trim(),
      unit: spec.unit.trim(),
      min: spec.min,
      max: spec.max,
    }
    if (kept !== undefined) return { ...kept, ...meta }
    const def = defaultScalarOf(spec)
    return {
      key: spec.key,
      ...meta,
      mode: 'default',
      staticValue: def,
      scale: 1,
      offset: 0,
      fallback: def,
    }
  })
}

/**
 * 按 XYZ 欧拉角旋转三维点坐标。
 * @param point 待旋转的三维点
 * @param deg 各轴旋转角度
 */
function rotateEulerXYZ(point: Vec3, deg: Vec3): Vec3 {
  const [rx, ry, rz] = deg.map((d) => (d * Math.PI) / 180) as Vec3
  let [x, y, z] = point
  const cx = Math.cos(rx)
  const sx = Math.sin(rx)
  ;[y, z] = [y * cx - z * sx, y * sx + z * cx]
  const cy = Math.cos(ry)
  const sy = Math.sin(ry)
  ;[x, z] = [x * cy + z * sy, -x * sy + z * cy]
  const cz = Math.cos(rz)
  const sz = Math.sin(rz)
  ;[x, y] = [x * cz - y * sz, x * sz + y * cz]
  return [x, y, z]
}

/**
 * 将模型局部坐标转换为世界坐标。
 * @param local 局部坐标点
 * @param model 模型变换参数
 */
function toWorldPoint(
  local: readonly [number, number, number],
  model: TwinModelRef,
): Vec3 {
  const scaled: Vec3 = [
    local[0] * model.scale,
    local[1] * model.scale,
    local[2] * model.scale,
  ]
  const rotated = rotateEulerXYZ(scaled, model.rotation)
  return [
    rotated[0] + model.position[0],
    rotated[1] + model.position[1],
    rotated[2] + model.position[2],
  ]
}

/**
 * 将特效包提供的局部推荐视点转换为世界坐标视点列表，跳过同名既有视点。
 * @param presets 特效包推荐视点预设
 * @param model 模型变换参数
 * @param existing 现有视点列表
 */
export function buildCamerasFromPresets(
  presets: readonly ModelEffectCameraPreset[],
  model: TwinModelRef,
  existing: readonly TwinCamera[],
): TwinCamera[] {
  const existingNames = new Set(existing.map((item) => item.name.trim()))
  const added: TwinCamera[] = []
  presets.forEach((preset, idx) => {
    if (existingNames.has(preset.label.trim())) return
    added.push({
      id: `camera-fx-${preset.key}-${Date.now().toString(36)}-${idx}`,
      name: preset.label,
      position: toWorldPoint(preset.position, model),
      target: toWorldPoint(preset.target, model),
      fov: preset.fov,
      isDefault: existing.length === 0 && added.length === 0,
    })
  })
  return added
}
