/**
 * @fileoverview 任意来源的 JSON → 合法 `TwinConfig`。渲染层与编辑器的唯一入口。
 */
import { TWIN_CONFIG_VERSION } from './constants'
import {
  normalizeCamera,
  normalizeModel,
  normalizeRoamTour,
  normalizeViewpoints,
} from './normalizeScene'
import {
  normalizeArrow,
  normalizeFlow,
  normalizePanel,
} from './normalizeElements'
import { normalizeFolders } from './normalizeFolders'
import {
  normalizePartClick,
  normalizePartDetail,
  normalizePartLook,
  normalizePartTint,
} from './normalizeParts'
import { normalizeClickDistance, normalizeVisibility } from './normalizeRules'
import {
  clampedOr,
  entityId,
  normalizeList,
  vec3,
  ORIGIN,
} from './normalizeShared'
import { isRecord, stringList, toFiniteNumber, trimmedString } from './sanitize'
import type { TwinAnchor, TwinConfig, TwinPart } from './types'
import { normalizePartEffect } from './partEffect'

const MAX_DECIMALS = 10

function normalizePart(raw: unknown, index: number): TwinPart | null {
  if (!isRecord(raw)) return null
  return {
    id: entityId(raw.id, 'part', index),
    name: trimmedString(raw.name),
    // ⚠ 悬空/自指/成环一律原样留着，由诊断报出来：清掉的话，用户把上级名字
    //   改错一个字看起来与「本来就是顶层」一模一样
    parentId: trimmedString(raw.parentId),
    nodes: stringList(raw.nodes),
    visibility: normalizeVisibility(raw.visibility, raw.visible),
    look: normalizePartLook(raw.look),
    tint: normalizePartTint(raw.tint),
    effect: normalizePartEffect(raw.effect),
    clickDistance: normalizeClickDistance(raw.clickDistance),
    click: normalizePartClick(raw.click),
    detail: normalizePartDetail(raw.detail),
  }
}

function normalizeAlertValue(raw: unknown): string {
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : ''
  if (typeof raw === 'boolean') return String(raw)
  return trimmedString(raw)
}

function normalizeAnchor(raw: unknown, index: number): TwinAnchor | null {
  if (!isRecord(raw)) return null
  const decimals = toFiniteNumber(raw.decimals)
  const alertValue = normalizeAlertValue(raw.alertValue)
  return {
    id: entityId(raw.id, 'anchor', index),
    ...(trimmedString(raw.detailPartId)
      ? { detailPartId: trimmedString(raw.detailPartId) }
      : {}),
    ...(alertValue ? { alertValue } : {}),
    name: trimmedString(raw.name),
    position: vec3(raw.position, ORIGIN),
    label: trimmedString(raw.label),
    unit: trimmedString(raw.unit),
    decimals:
      decimals === null
        ? null
        : clampedOr(Math.round(decimals), 0, 0, MAX_DECIMALS),
    visibility: normalizeVisibility(raw.visibility, raw.visible),
  }
}

/**
 * 任意来源的 JSON → 合法 TwinConfig。
 * ⚠ 幂等：`normalizeTwinConfig(normalizeTwinConfig(x))` 与一次的结果逐字段相同——
 * 铸 id 只用下标、颜色与数字的归一都收敛，且输出里没有 `undefined`（JSON 往返也不变形）。
 * 数组绑定行的文档序对齐口径以它的输出为准。
 * @param raw 落库的配置块
 */
export function normalizeTwinConfig(raw: unknown): TwinConfig {
  const source = isRecord(raw) ? raw : {}
  // ⚠ 实体表先归一：文件夹按归一化后的实体 id 剔悬空成员，顺序倒了会把合法成员误剔
  const parts = normalizeList(source.parts, normalizePart)
  const anchors = normalizeList(source.anchors, normalizeAnchor)
  const cameras = normalizeList(source.cameras, normalizeCamera)
  const panels = normalizeList(source.panels, normalizePanel)
  const arrows = normalizeList(source.arrows, normalizeArrow)
  const flows = normalizeList(source.flows, normalizeFlow)
  return {
    version: TWIN_CONFIG_VERSION,
    model: normalizeModel(source.model),
    parts,
    anchors,
    cameras,
    viewpoints: normalizeViewpoints(source.viewpoints),
    roamTour: normalizeRoamTour(source.roamTour),
    panels,
    arrows,
    flows,
    folders: normalizeFolders(source.folders, {
      parts,
      anchors,
      cameras,
      panels,
      arrows,
      flows,
    }),
  }
}
