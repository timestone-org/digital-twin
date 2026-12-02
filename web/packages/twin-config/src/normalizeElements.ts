/**
 * @fileoverview 三类带值元素的归一化：信息牌、立体箭头、能量流。
 *
 * ⚠ 三者的实时值都走**数组绑定按文档序对齐**，所以这里产出的顺序就是取值的
 * 行号。插一个元素会让它之后的每一行整体后移一格——编辑器改完必须重派绑定行。
 */
import {
  boolOr,
  clampedIntOr,
  clampedOr,
  entityId,
  normalizeList,
  oneOf,
  vec3,
  ORIGIN,
} from './normalizeShared'
import { normalizeVisibility } from './normalizeRules'
import { normalizePanelState, panelKindUsesState } from './panelState'
import { DEFAULT_PANEL_STYLE } from './panelStyle'
import {
  finiteOr,
  isRecord,
  normalizeColorSpec,
  toFiniteNumber,
  stringList,
  trimmedList,
  trimmedString,
} from './sanitize'
import {
  TWIN_BILLBOARD_MODES,
  TWIN_PANEL_DENSITIES,
  TWIN_PANEL_FIELD_KINDS,
  TWIN_PANEL_ORIENTS,
  TWIN_PANEL_TONES,
  TWIN_PANEL_VARIANTS,
  type TwinArrow,
  type TwinFlowLink,
  type TwinPanel,
  type TwinPanelField,
  type TwinPanelLevel,
  type TwinPanelStyle,
  type Vec3,
} from './types'

const MAX_DECIMALS = 10
/** 卡片宽度 0 = 自适应；上限防手滑输成一屏宽 */
const MAX_PANEL_WIDTH = 1200
/** 卡片最小高度 0 = 自适应；上限同宽度 */
const MAX_PANEL_HEIGHT = 1200
/** 字段分列上限：四列以上每格窄到放不下一个带单位的读数 */
export const MAX_PANEL_COLUMNS = 4
/** 阈值档上限：再多用户自己也读不出牌上现在是哪一档 */
const MAX_LEVELS = 6
/** 量程缺省 0–100：多数现场量是百分比，配了图形却没配量程时至少画得出来 */
const DEFAULT_RANGE_MAX = 100
/**
 * 牌整体大小的倍率区间；1 = 按模型体量自动定的那个大小。
 * ⚠ 下限压到 0.1：自动定出来的大小按模型对角线的一成算，大厂区上一成仍然很占地方，
 * 停在 0.2 时用户「调到最小还是大」。
 */
const MIN_PANEL_SCALE = 0.1
const MAX_PANEL_SCALE = 5
const MIN_FONT_SCALE = 0.5
const MAX_FONT_SCALE = 3
/** 箭头与流的几何倍率：负数与零都画不出东西 */
const MIN_GEOMETRY = 0.01
const MAX_GEOMETRY = 100
const DEFAULT_ACCENT = '--accent-primary'

/** 小数位：四舍五入并夹进上限；取不到即「不定位数」。 */
function decimalsOf(raw: unknown): number | null {
  const parsed = toFiniteNumber(raw)
  return parsed === null
    ? null
    : clampedOr(Math.round(parsed), 0, 0, MAX_DECIMALS)
}

function normalizePanelStyle(raw: unknown): TwinPanelStyle {
  const source = isRecord(raw) ? raw : {}
  const defaults = DEFAULT_PANEL_STYLE
  return {
    variant: oneOf(source.variant, TWIN_PANEL_VARIANTS, defaults.variant),
    orient: oneOf(source.orient, TWIN_PANEL_ORIENTS, defaults.orient),
    accent: normalizeColorSpec(source.accent) ?? defaults.accent,
    background: normalizeColorSpec(source.background) ?? defaults.background,
    width: clampedOr(source.width, defaults.width, 0, MAX_PANEL_WIDTH),
    height: clampedOr(source.height, defaults.height, 0, MAX_PANEL_HEIGHT),
    // ⚠ 取整：样式表只认整数档的 data-columns，2.5 会静默退成单列
    columns: clampedIntOr(
      source.columns,
      defaults.columns,
      1,
      MAX_PANEL_COLUMNS,
    ),
    density: oneOf(source.density, TWIN_PANEL_DENSITIES, defaults.density),
    scan: boolOr(source.scan, defaults.scan),
    corners: boolOr(source.corners, defaults.corners),
    grid: boolOr(source.grid, defaults.grid),
    fontScale: clampedOr(
      source.fontScale,
      defaults.fontScale,
      MIN_FONT_SCALE,
      MAX_FONT_SCALE,
    ),
    scale: clampedOr(
      source.scale,
      defaults.scale,
      MIN_PANEL_SCALE,
      MAX_PANEL_SCALE,
    ),
    animate: boolOr(source.animate, defaults.animate),
    pulse: boolOr(source.pulse, defaults.pulse),
  }
}

/**
 * 阈值档。
 * ⚠ 不排序：编辑器按文档序摆这几行，归一化偷偷重排会让用户改一个数字、
 * 整列跟着跳位。取档的一方本就与先后无关（见 `panelFieldTone`）。
 */
function normalizeLevels(raw: unknown): TwinPanelLevel[] {
  const built = normalizeList(raw, (item, index): TwinPanelLevel | null => {
    if (!isRecord(item)) return null
    const at = toFiniteNumber(item.at)
    if (at === null) return null
    return {
      id: entityId(item.id, 'level', index),
      at,
      tone: oneOf(item.tone, TWIN_PANEL_TONES, 'warning'),
    }
  })
  return built.slice(0, MAX_LEVELS)
}

/**
 * 信息牌与部件详情卡片共用的一个读数字段。
 * ⚠ 量程颠倒（上限 ≤ 下限）在这里**不纠正**：改成合法值等于替用户瞎猜他要的
 * 是哪一头，而图形会照着猜出来的量程画。这一档由 `collectTwinConfigIssues`
 * 报出去，渲染层遇到它退回纯文本。
 */
export function normalizePanelField(
  raw: unknown,
  index: number,
): TwinPanelField | null {
  if (!isRecord(raw)) return null
  const kind = oneOf(raw.kind, TWIN_PANEL_FIELD_KINDS, 'text')
  return {
    key: entityId(raw.key, 'field', index),
    label: trimmedString(raw.label),
    unit: trimmedString(raw.unit),
    prefix: trimmedString(raw.prefix),
    decimals: decimalsOf(raw.decimals),
    staticText: trimmedString(raw.staticText),
    kind,
    min: finiteOr(raw.min, 0),
    max: finiteOr(raw.max, DEFAULT_RANGE_MAX),
    levels: normalizeLevels(raw.levels),
    ...(panelKindUsesState(kind) || isRecord(raw.state)
      ? { state: normalizePanelState(raw.state) }
      : {}),
  }
}

/** 一张信息牌。 */
export function normalizePanel(raw: unknown, index: number): TwinPanel | null {
  if (!isRecord(raw)) return null
  const cameraIds = stringList(raw.cameraIds)
  return {
    id: entityId(raw.id, 'panel', index),
    ...(cameraIds.length ? { cameraIds } : {}),
    ...(raw.ignoreModelOcclusion === true
      ? { ignoreModelOcclusion: true }
      : {}),
    ...(raw.leaderToOrigin === true ? { leaderToOrigin: true } : {}),
    name: trimmedString(raw.name),
    subtitle: trimmedString(raw.subtitle),
    footnote: trimmedString(raw.footnote),
    anchorId: trimmedString(raw.anchorId),
    position: vec3(raw.position, ORIGIN),
    offset: vec3(raw.offset, ORIGIN),
    rotation: vec3(raw.rotation, ORIGIN),
    fields: normalizeList(raw.fields, normalizePanelField),
    billboard: oneOf(raw.billboard, TWIN_BILLBOARD_MODES, 'face'),
    style: normalizePanelStyle(raw.style),
    visibility: normalizeVisibility(raw.visibility, raw.visible),
  }
}

/** 朝上的缺省方向。 */
const UP: Vec3 = [0, 1, 0]

/**
 * 箭头朝向。
 * ⚠ 零向量在这里就换成 +Y，不留给渲染层：`normalize()` 一个零向量得到的是
 * NaN，整个箭头连同它的标签会从画面上消失，而控制台一声不吭。
 */
function usableDirection(raw: unknown): Vec3 {
  const built = vec3(raw, UP)
  const isZero = built.every((axis) => axis === 0)
  return isZero ? [...UP] : built
}

/** 一个立体箭头。 */
export function normalizeArrow(raw: unknown, index: number): TwinArrow | null {
  if (!isRecord(raw)) return null
  return {
    id: entityId(raw.id, 'arrow', index),
    name: trimmedString(raw.name),
    position: vec3(raw.position, ORIGIN),
    direction: usableDirection(raw.direction),
    length: clampedOr(raw.length, 1, MIN_GEOMETRY, MAX_GEOMETRY),
    width: clampedOr(raw.width, 1, MIN_GEOMETRY, MAX_GEOMETRY),
    labelText: trimmedString(raw.labelText),
    prefix: trimmedString(raw.prefix),
    unit: trimmedString(raw.unit),
    decimals: decimalsOf(raw.decimals),
    color: normalizeColorSpec(raw.color) ?? DEFAULT_ACCENT,
    visibility: normalizeVisibility(raw.visibility, raw.visible),
  }
}

/** 一条能量流。 */
export function normalizeFlow(
  raw: unknown,
  index: number,
): TwinFlowLink | null {
  if (!isRecord(raw)) return null
  return {
    id: entityId(raw.id, 'flow', index),
    name: trimmedString(raw.name),
    kind: trimmedString(raw.kind),
    // ⚠ 不去重：往返、回环都靠同一个锚点重复出现
    pathAnchors: trimmedList(raw.pathAnchors),
    width: clampedOr(raw.width, 1, MIN_GEOMETRY, MAX_GEOMETRY),
    reversible: raw.reversible === true,
    visibility: normalizeVisibility(raw.visibility, raw.visible),
  }
}

/** 信息牌字段在整份配置里的位置：牌 + 字段 + 扁平化后的行号。 */
export interface FlatPanelField {
  panelId: string
  field: TwinPanelField
  /** `<牌 id>::<字段 key>`，实时值按它索引。 */
  valueKey: string
}

/**
 * 把所有信息牌的字段按文档序摊平。
 * ⚠ 这个顺序就是 `panelValues` 的行号：派生绑定行与缝合读值必须都用它，
 * 各算各的会让每一行都有值、但全都接错了字段。
 * @param panels 归一化后的信息牌
 */
export function flattenPanelFields(
  panels: readonly TwinPanel[],
): FlatPanelField[] {
  return panels.flatMap((panel) =>
    panel.fields.map((field) => ({
      panelId: panel.id,
      field,
      valueKey: `${panel.id}::${field.key}`,
    })),
  )
}
