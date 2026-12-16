/**
 * @fileoverview 模型特效检查器的纯逻辑辅助：变量控制列表对账、推荐视点坐标变换与默认值解析。
 */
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

/** 将特效包变量默认值规范成数值，用于固定值与回退值初值。 */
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
 * 选中特效包后，将清单声明的变量与现有变量控制规则对齐：
 * 保留已有同名变量的绑定方式与映射参数，为新变量补齐默认项。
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

/** 将特效包自带的局部观察视点换算为世界坐标 `TwinCamera[]`，跳过同名既有视点。 */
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
