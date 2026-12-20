/** @fileoverview 模型特效包元信息与声明清单类型契约。 */

/** 模型特效变量值类型。 */
export type ModelEffectVarKind = 'number' | 'boolean' | 'enum'
/** 模型特效图层类型。 */
export type ModelEffectLayerKind =
  'airflow' | 'thermal' | 'mechanics' | 'holoFloor'

/** 特效枚举选项。 */
export interface ModelEffectOption {
  value: string
  label: string
}

/** 模型特效可调变量定义。 */
export interface ModelEffectVariable {
  key: string
  label: string
  unit: string
  kind: ModelEffectVarKind
  defaultValue: number | boolean | string
  min: number | null
  max: number | null
  step: number | null
  description: string
  options: readonly ModelEffectOption[]
}

/** 模型特效主题定义。 */
export interface ModelEffectTheme {
  key: string
  label: string
  swatch: string
}

/** 模型特效图层定义。 */
export interface ModelEffectLayer {
  key: string
  label: string
  kind: ModelEffectLayerKind
  defaultEnabled: boolean
}

/** 模型特效相机预设。 */
export interface ModelEffectCameraPreset {
  key: string
  label: string
  position: readonly [number, number, number]
  target: readonly [number, number, number]
  fov: number
}

/** 模型特效场景预设。 */
export interface ModelEffectScenario {
  key: string
  label: string
  color: string
  description: string
  presetValues: Readonly<Record<string, number>>
}

/** 模型特效声明清单。 */
export interface ModelEffectManifest {
  variables: readonly ModelEffectVariable[]
  themes: readonly ModelEffectTheme[]
  layers: readonly ModelEffectLayer[]
  hasXray: boolean
  cameraPresets: readonly ModelEffectCameraPreset[]
  scenarios: readonly ModelEffectScenario[]
}

/** 模型特效包记录。 */
export interface ModelEffect {
  id: string
  assetId: string
  name: string
  description: string
  schemaVersion: number
  sizeBytes: number
  checksum: string
  manifest: ModelEffectManifest
  createdAt: string
  updatedAt: string
  createdBy: string
}
