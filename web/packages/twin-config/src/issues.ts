/**
 * @fileoverview 归一化吞不掉的那几类错：重复 id、悬空引用与画不出来的配置。
 * 归一化只管形状，这些必须响亮报出去——静默降级对人尚可忍受，对 Agent 是致命的（ADR-0012）。
 */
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

/** 模型与漫游都是单例段，没有实体 id；诊断面板按它们跳到对应检查器。 */
const ROAM_TOUR_ENTITY_ID = 'roamTour'
const MODEL_ENTITY_ID = 'model'

/** 问题种类。 */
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
export type TwinConfigIssueKind = (typeof TWIN_CONFIG_ISSUE_KINDS)[number]

/** 一条配置问题。`path` 是出问题的字段路径，如 `anchors[2].id`。 */
export interface TwinConfigIssue {
  kind: TwinConfigIssueKind
  entityId: string
  path: string
  detail: string
}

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
 * 一组字段里重复的 key；只报后出现的那个。
 * @param fields 一张牌或一份部件详情的字段
 * @param entityId 牌或部件的 id
 * @param path 这组字段在配置里的路径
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
 * 同一张牌、同一份部件详情里字段 key 重复。
 * ⚠ 实时值按「实体 id::字段 key」缝：重复时后一个盖掉前一个，界面上两行同一个数。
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
 * 视点切换控件里列到的、但 `cameras` 里没有的 id。
 * ⚠ 渲染层对这种项是「直接不显示」——不报出来的话，用户看到的是一个少了
 * 两三个按钮的切换条，而配置里明明写着。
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
 * 信息牌指到一个不存在的锚点。
 * ⚠ 渲染层对这种牌是「退回自己的坐标继续画」——不报出来的话，牌会安静地
 * 停在原点或某个旧位置，而配置里明明写着锚点名。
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

/** 外观来源失配时保留引用并回退本部件配置。 */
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

/** 能量流路径上指到一个不存在的锚点。那一段会被直接跳过。 */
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
 * 能画出来的路径点数：只数解析得出的锚点，紧挨着的同一站只算一个。
 * @param path 路径上的锚点 id
 * @param known 存在的锚点 id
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
 * 能量流可解析的点不足两个。
 * ⚠ 一条线至少要两点，渲染层对这种流是整条不画——不报出来的话，用户看到的是
 * 「配了一条流但画面上什么都没有」。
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
 * 部件的点击取景指到一个不存在的预设视点。
 * ⚠ 渲染层对这种部件是「退回把它框进画面」——不报出来的话，用户看到的是
 * 「远距点它飞到的位置跟配的视点对不上」，而那与飞行没生效看起来一模一样。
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
 * 点击动作选了「飞到取景」，却既没有取景快照也没有预设视点。
 * ⚠ 渲染层这时退回 `approach`——不报出来的话，用户以为配好了一个机位，
 * 而现场飞到的是自动算出来的另一个位置。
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
 * 配了远距取景，却没配远近分界：远档整个不存在，那个取景永远飞不到。
 * ⚠ 不报的话，用户看到的是「配好了机位，点了却还是原地」——而配置里两处
 * 分别看都挑不出毛病。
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
 * 配了详情字段，自己不弹窗、也没有一个弹得出来的上级。
 * ⚠ 这些字段照样占绑定行——不报出来的话，用户绑完点位怎么点都看不到它们，
 * 而绑点面板上那几行看起来一切正常。
 * ⚠ 判定必须连**祖先**一起看：子件是从父件的装配栏里带出来看的，按「只看自己的
 * near」判会把每一个子件都报一遍，而那正是这次要显示的东西。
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
 * 近距点击要弹窗，详情却一个字段都没有：弹出来是一张空卡片。
 * ⚠ 后代里有取数的部件时不报：那是**纯容器父件**——机组自己不取数，四个子件
 * 各自取数，弹窗左栏正好把它们列出来。报了的话这个合法配法会一直挂着红点。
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
 * 上级指到一个不存在的部件。
 * ⚠ 运行态对这种部件是「当顶层照常弹」——不报出来的话，它安静地从父件的装配栏里
 * 没了，而配置里明明写着上级。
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
 * 沿上级往上走回到了自己（含直接指向自己）。
 * ⚠ 建树的那一支会断在重复那一环——不报出来的话，装配栏上安静地少几行，
 * 而没有任何迹象说明为什么少的是它们。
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
 * 装配压得太深。
 * ⚠ 这是可用性提醒不是错误：弹窗左栏每深一层缩进一格，压到第五层往后一行
 * 只剩两三个字的宽度。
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
 * 开了分档染色，却一档都没配。
 * ⚠ 渲染层对这种规则是「永远走回落色」——不报出来的话，用户看到的是
 * 「绑了点位、值也在变，颜色却一动不动」，而那与点位没通表现完全一样。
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
 * 区间档的上界不大于下界，这一档永远命中不了。
 * ⚠ 上界**不含**，所以 `from === to` 也是空区间——它看起来像「正好等于这个值」，
 * 实际一次都不会命中，而界面上两个数字并排摆着看不出问题。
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
 * 漫游轨迹里列到的、但 `cameras` 里没有的 id。
 * ⚠ 运行态对这种项是「跳过这一站」——不报出来的话，用户看到的是轨迹莫名少飞
 * 两站，而配置里明明还写着。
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
 * 开了漫游，可用的视点却不足两个。
 * ⚠ 一段都摊不出来时运行态整条不播——不报出来的话，用户看到的是「开关明明
 * 开着，镜头却一动不动」。
 */
function shortRoamTour(config: TwinConfig): TwinConfigIssue[] {
  const tour = config.roamTour
  // ⚠ 与真正起播的轨迹同一份过滤：悬空的与解不出姿态的都不算一站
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
 * 图形字段的量程上限不大于下限：进度条、仪表与趋势线都算不出「占几成」。
 * ⚠ 渲染层遇到这一档退回纯文本——图形安静地不见了，配置里却明明配着，
 * 不报出来用户只会以为是画法没生效。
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

/** 模型特效配置的完整性检查：未选方案、无模型残留、孤儿变量与重复变量 key。 */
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
 * 收齐一份归一化配置里的全部问题，按重复 id → 悬空引用 → 画不出来的顺序；
 * 没有问题返回空数组。
 * @param config 归一化后的配置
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
