/** @fileoverview 孪生配置的语义完整性诊断，检出重复标识、悬空引用与无效配置。 */
import { MIN_ROAM_TOUR_STOPS } from './normalizeScene'
import { partFocusView } from './cameraSelect'
import { panelFieldSpan, panelKindUsesRange } from './panelGraph'
import { roamTourStops } from './roamTimeline'
import {
  MAX_ASSEMBLY_DEPTH,
  hasFieldedDescendant,
  partAncestors,
  partDetailReachable,
  partOnParentCycle,
} from './partTree'
import type { TwinConfig } from './types'

const ROAM_TOUR_ENTITY_ID = 'roamTour' // 漫游配置诊断实体标识
const MODEL_ENTITY_ID = 'model' // 模型配置诊断实体标识

// 孪生配置诊断问题类型集合
export const TWIN_CONFIG_ISSUE_KINDS = [
  'duplicate-id',
  'duplicate-field-key',
  'dangling-camera',
  'dangling-anchor',
  'flow-too-short',
  'dangling-part-camera',
  'part-focus-no-target',
  'part-far-unreachable',
  'part-detail-unreachable',
  'part-detail-empty',
  'dangling-part-parent',
  'dangling-anchor-detail',
  'dangling-panel-style',
  'part-parent-cycle',
  'part-parent-too-deep',
  'roam-too-short',
  'tint-no-stops',
  'tint-empty-range',
  'panel-empty-range',
  'model-effect-missing-id',
  'model-effect-orphan',
  'model-effect-orphan-vars',
  'model-effect-duplicate-var',
] as const
/** 孪生配置诊断问题类型。 */
export type TwinConfigIssueKind = (typeof TWIN_CONFIG_ISSUE_KINDS)[number]

/** 单条孪生配置诊断问题记录。 */
export interface TwinConfigIssue {
  kind: TwinConfigIssueKind
  entityId: string
  path: string
  detail: string
}

/**
 * 检查实体列表中的重复标识。
 * @param section 配置段名称
 * @param items 含标识的实体列表
 */
function duplicateIds(
  section: string,
  items: readonly { id: string }[],
): TwinConfigIssue[] {
  const seen = new Set<string>()
  const out: TwinConfigIssue[] = []
  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      out.push({
        kind: 'duplicate-id',
        entityId: item.id,
        path: `${section}[${index}].id`,
        detail: '同一个 id 出现两次，缝合实时值时后者会覆盖前者',
      })
    }
    seen.add(item.id)
  })
  return out
}

/**
 * 检查单组字段中的重复字段键。
 * @param fields 待检查字段列表
 * @param entityId 所属实体标识
 * @param path 字段组路径
 */
function duplicateKeysIn(
  fields: readonly { key: string }[],
  entityId: string,
  path: string,
): TwinConfigIssue[] {
  const seen = new Set<string>()
  const out: TwinConfigIssue[] = []
  fields.forEach((field, index) => {
    if (seen.has(field.key))
      out.push({
        kind: 'duplicate-field-key',
        entityId,
        path: `${path}[${index}].key`,
        detail: `字段 key「${field.key}」重复，两个字段会显示同一个读数`,
      })
    seen.add(field.key)
  })
  return out
}

/**
 * 检查信息牌与部件详情中的重复字段键。
 * @param config 归一化后的孪生配置
 */
function duplicateFieldKeys(config: TwinConfig): TwinConfigIssue[] {
  return [
    ...config.panels.flatMap((panel, index) =>
      duplicateKeysIn(panel.fields, panel.id, `panels[${index}].fields`),
    ),
    ...config.parts.flatMap((part, index) =>
      duplicateKeysIn(
        part.detail.fields,
        part.id,
        `parts[${index}].detail.fields`,
      ),
    ),
  ]
}

/**
 * 检查视点切换条中不存在的视点引用。
 * @param config 归一化后的孪生配置
 */
function danglingCameras(config: TwinConfig): TwinConfigIssue[] {
  const known = new Set(config.cameras.map((item) => item.id))
  return config.viewpoints.items
    .map((id, index) => ({ id, index }))
    .filter((ref) => !known.has(ref.id))
    .map((ref) => ({
      kind: 'dangling-camera' as const,
      entityId: ref.id,
      path: `viewpoints.items[${ref.index}]`,
      detail: `找不到视点 ${ref.id}，切换条上会少这一个`,
    }))
}

/**
 * 检查信息牌中不存在的锚点引用。
 * @param config 归一化后的孪生配置
 * @param known 存在的锚点标识集合
 */
function danglingPanelAnchors(
  config: TwinConfig,
  known: ReadonlySet<string>,
): TwinConfigIssue[] {
  return config.panels
    .map((panel, index) => ({ panel, index }))
    .filter((ref) => ref.panel.anchorId !== '')
    .filter((ref) => !known.has(ref.panel.anchorId))
    .map((ref) => ({
      kind: 'dangling-anchor' as const,
      entityId: ref.panel.id,
      path: `panels[${ref.index}].anchorId`,
      detail: `找不到锚点 ${ref.panel.anchorId}，这张牌会退回自己的坐标`,
    }))
}

/**
 * 检查部件详情外观来源引用的信息牌是否存在。
 * @param config 归一化后的孪生配置
 */
function missingDetailStyles(config: TwinConfig): TwinConfigIssue[] {
  const panelIds = new Set(config.panels.map((panel) => panel.id))
  return config.parts.flatMap((part, index) =>
    !part.detail.tableLayout &&
    !part.detail.tableLayout &&
    part.detail.stylePanelId &&
    !panelIds.has(part.detail.stylePanelId)
      ? [
          {
            kind: 'dangling-panel-style',
            entityId: part.id,
            path: `parts[${index}].detail.stylePanelId`,
            detail: '外观来源信息牌已不存在，当前使用部件独立配置。',
          },
        ]
      : [],
  )
}

/**
 * 检查锚点关联的详情部件是否存在。
 * @param config 归一化后的孪生配置
 */
function danglingAnchorDetails(config: TwinConfig): TwinConfigIssue[] {
  const parts = new Set(config.parts.map((part) => part.id))
  return config.anchors.flatMap((anchor, index) =>
    anchor.detailPartId && !parts.has(anchor.detailPartId)
      ? [
          {
            kind: 'dangling-anchor-detail',
            entityId: anchor.id,
            path: `anchors[${index}].detailPartId`,
            detail: `找不到详情部件 ${anchor.detailPartId}，当前锚点只展示读数`,
          },
        ]
      : [],
  )
}

/**
 * 检查能量流路径中不存在的锚点引用。
 * @param config 归一化后的孪生配置
 * @param known 存在的锚点标识集合
 */
function danglingFlowAnchors(
  config: TwinConfig,
  known: ReadonlySet<string>,
): TwinConfigIssue[] {
  return config.flows.flatMap((flow, index) =>
    flow.pathAnchors
      .map((anchorId, slot) => ({ anchorId, slot }))
      .filter((ref) => !known.has(ref.anchorId))
      .map((ref) => ({
        kind: 'dangling-anchor' as const,
        entityId: flow.id,
        path: `flows[${index}].pathAnchors[${ref.slot}]`,
        detail: `找不到锚点 ${ref.anchorId}，这条流会少一段`,
      })),
  )
}

/**
 * 统计能量流路径中有效且连续去重的锚点数量。
 * @param path 路径锚点标识序列
 * @param known 存在的锚点标识集合
 */
function drawableStops(
  path: readonly string[],
  known: ReadonlySet<string>,
): number {
  let count = 0
  let previous: string | null = null
  for (const id of path) {
    if (!known.has(id) || id === previous) continue
    count += 1
    previous = id
  }
  return count
}

/**
 * 检查有效路径点不足两个的能量流。
 * @param config 归一化后的孪生配置
 * @param known 存在的锚点标识集合
 */
function shortFlows(
  config: TwinConfig,
  known: ReadonlySet<string>,
): TwinConfigIssue[] {
  return config.flows
    .map((flow, index) => ({ flow, index }))
    .filter((ref) => drawableStops(ref.flow.pathAnchors, known) < 2)
    .map((ref) => ({
      kind: 'flow-too-short' as const,
      entityId: ref.flow.id,
      path: `flows[${ref.index}].pathAnchors`,
      detail: '可解析的路径点不足两个，这条流画不出来',
    }))
}

/**
 * 检查部件点击取景中不存在的预设视点引用。
 * @param config 归一化后的孪生配置
 * @param known 存在的视点标识集合
 */
function danglingPartCameras(
  config: TwinConfig,
  known: ReadonlySet<string>,
): TwinConfigIssue[] {
  return config.parts
    .map((part, index) => ({ part, index }))
    .filter((ref) => ref.part.click.viewSource === 'camera')
    .filter((ref) => ref.part.click.cameraId !== '')
    .filter((ref) => !known.has(ref.part.click.cameraId))
    .map((ref) => ({
      kind: 'dangling-part-camera' as const,
      entityId: ref.part.id,
      path: `parts[${ref.index}].click.cameraId`,
      detail: `找不到视点 ${ref.part.click.cameraId}，点击会退回把这个部件框进画面`,
    }))
}

/**
 * 检查启用取景跳转但缺少有效目标的部件点击配置。
 * @param config 归一化后的孪生配置
 * @param known 存在的视点标识集合
 */
function partFocusWithoutTarget(
  config: TwinConfig,
  known: ReadonlySet<string>,
): TwinConfigIssue[] {
  return config.parts
    .map((part, index) => ({ part, index }))
    .filter(
      (ref) => ref.part.click.far === 'view' || ref.part.click.near === 'view',
    )
    .filter((ref) => partFocusView(ref.part, config.cameras) === null)
    .filter(
      (ref) =>
        ref.part.click.viewSource === 'snapshot' ||
        ref.part.click.cameraId === '' ||
        known.has(ref.part.click.cameraId),
    )
    .map((ref) => ({
      kind: 'part-focus-no-target' as const,
      entityId: ref.part.id,
      path: `parts[${ref.index}].click.${ref.part.click.near === 'view' ? 'near' : 'far'}`,
      detail: '所选取景来源没有有效目标，点击会退回自动框住部件',
    }))
}

/**
 * 检查远距取景无法触发的部件配置。
 * @param config 归一化后的孪生配置
 */
function unreachablePartFarAction(config: TwinConfig): TwinConfigIssue[] {
  return config.parts
    .map((part, index) => ({ part, index }))
    .filter((ref) => ref.part.click.far === 'view')
    .filter((ref) => ref.part.click.near !== 'view')
    .filter((ref) => ref.part.clickDistance.farThreshold === null)
    .map((ref) => ({
      kind: 'part-far-unreachable' as const,
      entityId: ref.part.id,
      path: `parts[${ref.index}].clickDistance.farThreshold`,
      detail: '没配远近分界，每一下都算近距点击，远距取景永远飞不到',
    }))
}

/**
 * 检查配置了详情字段但无法通过交互打开的部件。
 * @param config 归一化后的孪生配置
 */
function unreachablePartDetails(config: TwinConfig): TwinConfigIssue[] {
  const linked = new Set(
    config.anchors.flatMap((anchor) =>
      anchor.detailPartId && anchor.visibility.visible
        ? [anchor.detailPartId]
        : [],
    ),
  )
  return config.parts
    .map((part, index) => ({ part, index }))
    .filter((ref) => ref.part.detail.fields.length > 0)
    .filter((ref) => !partDetailReachable(config.parts, ref.part.id, linked))
    .map((ref) => ({
      kind: 'part-detail-unreachable' as const,
      entityId: ref.part.id,
      path: `parts[${ref.index}].click.near`,
      detail: `配了 ${ref.part.detail.fields.length} 个详情字段，但近距点击不弹窗，它们永远显示不出来`,
    }))
}

/**
 * 检查启用详情弹窗但自身及后代均无详情字段的部件。
 * @param config 归一化后的孪生配置
 */
function emptyPartDetails(config: TwinConfig): TwinConfigIssue[] {
  return config.parts
    .map((part, index) => ({ part, index }))
    .filter((ref) => ref.part.click.near === 'detail')
    .filter((ref) => ref.part.detail.fields.length === 0)
    .filter((ref) => !hasFieldedDescendant(config.parts, ref.part.id))
    .map((ref) => ({
      kind: 'part-detail-empty' as const,
      entityId: ref.part.id,
      path: `parts[${ref.index}].detail.fields`,
      detail: '近距点击要弹详情，但一个字段都没配，弹出来是一张空卡片',
    }))
}

/**
 * 检查部件配置中不存在的上级部件引用。
 * @param config 归一化后的孪生配置
 */
function danglingPartParents(config: TwinConfig): TwinConfigIssue[] {
  const known = new Set(config.parts.map((item) => item.id))
  return config.parts
    .map((part, index) => ({ part, index }))
    .filter((ref) => ref.part.parentId !== '')
    .filter((ref) => !known.has(ref.part.parentId))
    .map((ref) => ({
      kind: 'dangling-part-parent' as const,
      entityId: ref.part.id,
      path: `parts[${ref.index}].parentId`,
      detail: `找不到部件 ${ref.part.parentId}，这个部件会当顶层处理`,
    }))
}

/**
 * 检查存在自指或循环引用的部件层级关系。
 * @param config 归一化后的孪生配置
 */
function partParentCycles(config: TwinConfig): TwinConfigIssue[] {
  return config.parts
    .map((part, index) => ({ part, index }))
    .filter((ref) => partOnParentCycle(config.parts, ref.part.id))
    .map((ref) => ({
      kind: 'part-parent-cycle' as const,
      entityId: ref.part.id,
      path: `parts[${ref.index}].parentId`,
      detail:
        ref.part.parentId === ref.part.id
          ? '上级指向了自己，这个部件会当顶层处理'
          : '沿上级往上走回到了自己，装配清单会断在这一环',
    }))
}

/**
 * 检查超出建议层级深度的部件装配关系。
 * @param config 归一化后的孪生配置
 */
function deepPartParents(config: TwinConfig): TwinConfigIssue[] {
  return config.parts
    .map((part, index) => ({
      part,
      index,
      depth: partAncestors(config.parts, part.id).length,
    }))
    .filter((ref) => ref.depth > MAX_ASSEMBLY_DEPTH)
    .map((ref) => ({
      kind: 'part-parent-too-deep' as const,
      entityId: ref.part.id,
      path: `parts[${ref.index}].parentId`,
      detail: `上面压了 ${ref.depth} 层，装配栏的缩进会吃光行宽`,
    }))
}

/**
 * 检查启用分档染色但未配置任何档位的部件。
 * @param config 归一化后的孪生配置
 */
function tintWithoutStops(config: TwinConfig): TwinConfigIssue[] {
  return config.parts
    .map((part, index) => ({ part, index }))
    .filter((ref) => ref.part.tint?.mode === 'stops')
    .filter((ref) => ref.part.tint?.stops.length === 0)
    .map((ref) => ({
      kind: 'tint-no-stops' as const,
      entityId: ref.part.id,
      path: `parts[${ref.index}].tint.stops`,
      detail: '一档都没配，这个部件的颜色永远只会是回落色',
    }))
}

/**
 * 检查染色区间上下界无效的空区间档位。
 * @param config 归一化后的孪生配置
 */
function emptyTintRanges(config: TwinConfig): TwinConfigIssue[] {
  return config.parts.flatMap((part, index) =>
    (part.tint?.stops ?? [])
      .map((stop, slot) => ({ stop, slot }))
      .filter((ref) => ref.stop.match === 'range')
      .filter((ref) => ref.stop.from !== null && ref.stop.to !== null)
      .filter((ref) => (ref.stop.from ?? 0) >= (ref.stop.to ?? 0))
      .map((ref) => ({
        kind: 'tint-empty-range' as const,
        entityId: part.id,
        path: `parts[${index}].tint.stops[${ref.slot}]`,
        detail: `区间 [${ref.stop.from}, ${ref.stop.to}) 是空的，这一档永远不会命中`,
      })),
  )
}

/**
 * 检查漫游轨迹中不存在的视点引用。
 * @param config 归一化后的孪生配置
 * @param known 存在的视点标识集合
 */
function danglingRoamCameras(
  config: TwinConfig,
  known: ReadonlySet<string>,
): TwinConfigIssue[] {
  return config.roamTour.items
    .map((id, index) => ({ id, index }))
    .filter((ref) => !known.has(ref.id))
    .map((ref) => ({
      kind: 'dangling-camera' as const,
      entityId: ref.id,
      path: `roamTour.items[${ref.index}]`,
      detail: `找不到视点 ${ref.id}，漫游会跳过这一站`,
    }))
}

/**
 * 检查启用漫游但可用视点不足两个的配置。
 * @param config 归一化后的孪生配置
 */
function shortRoamTour(config: TwinConfig): TwinConfigIssue[] {
  const tour = config.roamTour
  const usable = roamTourStops(config.cameras, tour)
  if (!tour.enabled || usable.length >= MIN_ROAM_TOUR_STOPS) return []
  return [
    {
      kind: 'roam-too-short',
      entityId: ROAM_TOUR_ENTITY_ID,
      path: 'roamTour.items',
      detail: '轨迹上可用的视点不足两个，漫游不会开始',
    },
  ]
}

/**
 * 检查信息牌图形字段的无效量程配置。
 * @param config 归一化后的孪生配置
 */
function emptyPanelRanges(config: TwinConfig): TwinConfigIssue[] {
  return config.panels.flatMap((panel, index) =>
    panel.fields
      .map((field, slot) => ({ field, slot }))
      .filter((ref) => panelKindUsesRange(ref.field.kind))
      .filter((ref) => panelFieldSpan(ref.field) === null)
      .map((ref) => ({
        kind: 'panel-empty-range' as const,
        entityId: panel.id,
        path: `panels[${index}].fields[${ref.slot}].max`,
        detail: `量程上限 ${ref.field.max} 不大于下限 ${ref.field.min}，这个字段会退回纯文本`,
      })),
  )
}

/**
 * 检查模型特效配置的完整性与变量键唯一性。
 * @param config 归一化后的孪生配置
 */
function modelEffectIssues(config: TwinConfig): TwinConfigIssue[] {
  const { asset, effect } = config.model
  const issues: TwinConfigIssue[] = []
  if (
    asset === '' &&
    (effect.enabled || effect.effectId !== '' || effect.variables.length > 0)
  ) {
    issues.push({
      kind: 'model-effect-orphan',
      entityId: MODEL_ENTITY_ID,
      path: 'model.effect',
      detail: '尚未选择三维模型，但保留了旧模型特效配置',
    })
    return issues
  }
  if (effect.enabled && effect.effectId === '') {
    issues.push({
      kind: 'model-effect-missing-id',
      entityId: MODEL_ENTITY_ID,
      path: 'model.effect.effectId',
      detail: '已启用模型特效，但尚未选择特效方案',
    })
  }
  if (effect.effectId === '' && effect.variables.length > 0) {
    issues.push({
      kind: 'model-effect-orphan-vars',
      entityId: MODEL_ENTITY_ID,
      path: 'model.effect.variables',
      detail: `未选择模型特效方案，但仍残留 ${effect.variables.length} 条变量映射`,
    })
  }
  const seen = new Set<string>()
  effect.variables.forEach((item, index) => {
    if (seen.has(item.key)) {
      issues.push({
        kind: 'model-effect-duplicate-var',
        entityId: MODEL_ENTITY_ID,
        path: `model.effect.variables[${index}].key`,
        detail: `模型特效变量「${item.key}」重复，后者会覆盖前者`,
      })
    }
    seen.add(item.key)
  })
  return issues
}

/**
 * 收集归一化孪生配置中的全部语义问题，无问题时返回空数组。
 * @param config 归一化后的孪生配置
 */
export function collectTwinConfigIssues(config: TwinConfig): TwinConfigIssue[] {
  const anchorIds = new Set(config.anchors.map((item) => item.id))
  const cameraIds = new Set(config.cameras.map((item) => item.id))
  return [
    ...duplicateIds('parts', config.parts),
    ...duplicateIds('anchors', config.anchors),
    ...danglingAnchorDetails(config),
    ...missingDetailStyles(config),
    ...duplicateIds('cameras', config.cameras),
    ...duplicateIds('panels', config.panels),
    ...duplicateIds('arrows', config.arrows),
    ...duplicateIds('flows', config.flows),
    ...duplicateFieldKeys(config),
    ...danglingCameras(config),
    ...danglingRoamCameras(config, cameraIds),
    ...config.panels.flatMap((panel, index) =>
      (panel.cameraIds ?? []).flatMap((id, n) =>
        cameraIds.has(id)
          ? []
          : [
              {
                kind: 'dangling-camera' as const,
                entityId: panel.id,
                path: `panels[${index}].cameraIds[${n}]`,
                detail: `这张信息牌引用的视点 ${id} 已不存在`,
              },
            ],
      ),
    ),
    ...danglingPanelAnchors(config, anchorIds),
    ...danglingFlowAnchors(config, anchorIds),
    ...shortFlows(config, anchorIds),
    ...shortRoamTour(config),
    ...danglingPartCameras(config, cameraIds),
    ...danglingPartParents(config),
    ...partFocusWithoutTarget(config, cameraIds),
    ...unreachablePartFarAction(config),
    ...unreachablePartDetails(config),
    ...emptyPartDetails(config),
    ...partParentCycles(config),
    ...deepPartParents(config),
    ...tintWithoutStops(config),
    ...emptyTintRanges(config),
    ...emptyPanelRanges(config),
    ...modelEffectIssues(config),
  ]
}
