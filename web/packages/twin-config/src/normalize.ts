/** @fileoverview 将任意来源数据归一化为合法的孪生配置对象。 */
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

const MAX_DECIMALS = 10 // 数值小数位上限

/**
 * 归一化单个部件配置。
 * @param raw 原始部件数据
 * @param index 原始列表下标
 */
function normalizePart(raw: unknown, index: number): TwinPart | null {
  if (!isRecord(raw)) return null
  return {
    id: entityId(raw.id, 'part', index),
    name: trimmedString(raw.name),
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

/**
 * 归一化锚点告警匹配值。
 * @param raw 原始告警值
 */
function normalizeAlertValue(raw: unknown): string {
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : ''
  if (typeof raw === 'boolean') return String(raw)
  return trimmedString(raw)
}

/**
 * 归一化单个锚点配置。
 * @param raw 原始锚点数据
 * @param index 原始列表下标
 */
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
 * 将任意来源数据幂等归一化为合法的孪生配置。
 * @param raw 原始孪生配置数据
 */
export function normalizeTwinConfig(raw: unknown): TwinConfig {
  const source = isRecord(raw) ? raw : {}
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
