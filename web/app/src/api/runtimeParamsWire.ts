/** @fileoverview 运行参数线上数据结构及其到前端载荷的校验与转换函数。 */
import type {
  RuntimeParamDanger,
  RuntimeParamItem,
  RuntimeParamKind,
  RuntimeParamSection,
  RuntimeParamTier,
} from '@dt/contracts'
import { RUNTIME_PARAM_SECTIONS } from '@dt/contracts'

import { TransportError } from './client'

/** 单个运行参数项的线上数据结构。 */
export interface RuntimeParamItemWire {
  section: string
  key: string
  env_name: string
  write_code: string
  label: string
  hint: string
  kind: RuntimeParamKind
  unit: string
  step: number
  minimum: number
  maximum: number
  tier: RuntimeParamTier
  danger: RuntimeParamDanger | null
  value: number | boolean | string
  default_value: number | boolean | string
  previous_value: number | boolean | string | null
  is_overridden: boolean
  updated_by: string | null
  updated_by_name?: string | null
  updated_at: string | null
}

/**
 * 校验并将运行参数分组收窄为已知枚举成员。
 * @param raw 线上分组标识
 */
function toSection(raw: string): RuntimeParamSection {
  const found = RUNTIME_PARAM_SECTIONS.find((candidate) => candidate === raw)
  if (found === undefined) {
    throw new TransportError(0, `未知的运行参数分组：${raw}`)
  }
  return found
}

/**
 * 将线上运行参数项转换为前端载荷。
 * @param wire 线上的运行参数项
 */
export function toRuntimeParamItem(
  wire: RuntimeParamItemWire,
): RuntimeParamItem {
  return {
    section: toSection(wire.section),
    key: wire.key,
    envName: wire.env_name,
    writeCode: wire.write_code,
    label: wire.label,
    hint: wire.hint,
    kind: wire.kind,
    unit: wire.unit,
    step: wire.step,
    minimum: wire.minimum,
    maximum: wire.maximum,
    tier: wire.tier,
    danger: wire.danger,
    value: wire.value,
    defaultValue: wire.default_value,
    overridden: wire.is_overridden,
    updatedBy: wire.updated_by,
    updatedByName: wire.updated_by_name ?? null,
    updatedAt: wire.updated_at,
    previousValue: wire.previous_value,
  }
}
