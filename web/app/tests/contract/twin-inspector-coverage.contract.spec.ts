/**
 * @fileoverview 校验孪生配置契约中各接口及其字段均在对应检查器组件中提供编辑入口。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB_ROOT = process.cwd() // 前端工作区根目录
const TYPES = join(WEB_ROOT, 'packages', 'twin-config', 'src', 'types.ts') // 孪生契约类型定义文件
// 孪生编辑器组件根目录
const COMPONENTS = join(
  WEB_ROOT,
  'app',
  'src',
  'pages',
  'TwinEditor',
  'components',
)

// 各契约接口对应的检查器与脚本文件清单
const OWNERS: Readonly<Record<string, readonly string[]>> = {
  TwinModelRef: ['inspector/ModelInspector.vue'],
  TwinModelEffect: ['fields/ModelEffectFields.vue'],
  TwinModelEffectVarControl: ['fields/ModelEffectVarRow.vue'],
  TwinModelAnimations: [
    'inspector/ModelInspector.vue',
    'TwinAnimationInspector.vue',
  ],
  TwinStarfield: ['fields/SceneEffectsFields.vue'],
  TwinPedestal: ['fields/SceneEffectsFields.vue'],
  TwinLightColumn: ['fields/SceneEffectsFields.vue'],
  TwinSceneEffects: ['fields/SceneEffectsFields.vue'],
  TwinPart: ['inspector/PartInspector.vue', 'fields/PartParentFields.vue'],
  TwinPartClick: ['fields/PartClickFields.vue'],
  TwinClickDistanceRule: ['fields/PartClickFields.vue'],
  TwinPartDetail: ['fields/PartDetailFields.vue'],
  TwinFocusView: ['fields/PartClickFields.vue'],
  TwinPartLook: ['fields/PartLookFields.vue'],
  TwinPartTint: ['fields/PartTintFields.vue'],
  TwinPartEffect: ['fields/PartEffectFields.vue'],
  TwinTintGradient: ['fields/PartTintFields.vue'],
  TwinTintStop: ['fields/TintStopRow.vue'],
  TwinAnchor: ['inspector/AnchorInspector.vue'],
  TwinCamera: ['inspector/CameraInspector.vue'],
  TwinViewpointSwitcher: ['inspector/ViewpointsInspector.vue'],
  TwinRoamTour: [
    'inspector/RoamTourInspector.vue',
    'fields/RoamStopList.vue',
    'fields/RoamSegmentFields.vue',
  ],
  TwinRoamTourSegment: ['fields/RoamSegmentFields.vue'],
  TwinPanel: ['inspector/PanelInspector.vue'],
  TwinPanelStyle: [
    'inspector/PanelStyleFields.vue',
    'inspector/PanelInspector.vue',
  ],
  TwinPanelField: ['fields/PanelFieldList.vue', 'fields/PanelFieldGraph.vue'],
  TwinPanelState: ['fields/PanelFieldState.vue'],
  TwinPanelStateItem: ['fields/PanelFieldState.vue'],
  TwinPanelLevel: ['fields/PanelFieldGraph.vue'],
  TwinArrow: ['inspector/ArrowInspector.vue'],
  TwinFlowLink: ['inspector/FlowInspector.vue'],
  TwinVisibilityRule: ['fields/VisibilityFields.vue'],
  TwinVisibilityFade: ['fields/VisibilityFields.vue'],
  TwinDistanceRule: ['fields/DistanceField.vue'],
  TwinOutlineFolder: [
    'OutlineFolderRow.vue',
    'TwinOutline.vue',
    '../scripts/folderOps.ts',
  ],
}

const NOT_EDITABLE = new Set(['id', 'version']) // 无需用户手改的系统字段

// 刻意不提供编辑控件的历史保留字段
const NO_CONTROL_ON_PURPOSE = new Set([
  'originalMaterials', // 无编辑控件的保留字段
])

/**
 * 提取源码中导出的各接口及其顶层字段名。
 * @param source 类型定义文件源码
 */
function interfaceFields(source: string): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const block of source.matchAll(/export interface (\w+) \{(.*?)\n\}/gs)) {
    const [, name = '', body = ''] = block
    found.set(
      name,
      [...body.matchAll(/^ {2}(\w+)\??:/gm)].map(([, key = '']) => key),
    )
  }
  return found
}

const FIELDS = interfaceFields(readFileSync(TYPES, 'utf8')) // 契约接口与字段映射

const VALUE_SHAPES = /Values?$/ // 排除的取值对象接口命名模式

const VALUE_META_SHAPES = new Set(['TwinValueMeta', 'TwinSceneValueMeta']) // 排除的运行期元信息接口

const DERIVED_SHAPES = new Set(['TwinPartAppearance']) // 排除的派生计算结果接口

const checked = [...FIELDS.keys()].filter(
  (name) =>
    !VALUE_SHAPES.test(name) &&
    !VALUE_META_SHAPES.has(name) &&
    !DERIVED_SHAPES.has(name) &&
    name !== 'TwinConfig',
)

/** 校验检查器对孪生配置契约各接口与字段的覆盖情况。 */
describe('检查器覆盖了整份孪生契约', () => {
  /** 校验每个待检契约接口均已登记负责文件。 */
  it.each(checked)('%s 有人负责', (name) => {
    expect(Object.keys(OWNERS)).toContain(name)
  })

  /** 校验已登记接口的所有可编辑字段均在负责文件中出现。 */
  it.each(Object.entries(OWNERS))('%s 的每个字段都能改', (name, owners) => {
    const fields = FIELDS.get(name) ?? []
    expect(fields.length).toBeGreaterThan(0)

    const sources = owners
      .map((rel) => readFileSync(join(COMPONENTS, rel), 'utf8'))
      .join('\n')
    const missing = fields.filter(
      (field) =>
        !NOT_EDITABLE.has(field) &&
        !NO_CONTROL_ON_PURPOSE.has(field) &&
        !new RegExp(`\\b${field}\\b`).test(sources),
    )

    expect(missing).toEqual([])
  })
})
