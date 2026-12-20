/** @fileoverview 运行参数线上数据结构及其到前端载荷的校验与转换函数。 */
import type {
  RuntimeParamDanger,
  RuntimeParamItem,
  RuntimeParamKind,
  RuntimeParamSection,
  RuntimeParamTier,
} from '@dt/contracts'
import {
  RUNTIME_PARAM_DANGERS,
  RUNTIME_PARAM_KINDS,
  RUNTIME_PARAM_SECTIONS,
  RUNTIME_PARAM_TIERS,
} from '@dt/contracts'

import { TransportError } from './client'

/** 单个运行参数项的线上数据结构。 */
export interface RuntimeParamItemWire {
  section: string
  key: string
  env_name: string
  write_code: string
  label: string
  hint: string
  kind: string
  unit: string
  step: number
  minimum: number
  maximum: number
  tier: string
  danger: string | null
  value: number | boolean | string
  default_value: number | boolean | string
  previous_value: number | boolean | string | null
  is_overridden: boolean
  updated_by: string | null
  updated_by_name?: string | null
  updated_at: string | null
}

/**
 * 校验并窄化闭合枚举集合中的取值，无法识别时抛出错误。
 * @param raw 线上原始取值
 * @param known 允许的取值集合
 * @param what 报错文案使用的字段名称
 */
function narrowed<ValueT extends string>(
  raw: unknown,
  known: readonly ValueT[],
  what: string,
): ValueT {
  const found = known.find((candidate) => candidate === raw)
  if (found === undefined) {
    throw new TransportError(0, `未知的${what}：${String(raw)}`)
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
    section: narrowed<RuntimeParamSection>(
      wire.section,
      RUNTIME_PARAM_SECTIONS,
      '运行参数分组',
    ),
    key: wire.key,
    envName: wire.env_name,
    writeCode: wire.write_code,
    label: wire.label,
    hint: wire.hint,
    kind: narrowed<RuntimeParamKind>(
      wire.kind,
      RUNTIME_PARAM_KINDS,
      '运行参数控件类型',
    ),
    unit: wire.unit,
    step: wire.step,
    minimum: wire.minimum,
    maximum: wire.maximum,
    tier: narrowed<RuntimeParamTier>(
      wire.tier,
      RUNTIME_PARAM_TIERS,
      '运行参数生效档位',
    ),
    danger:
      wire.danger === null
        ? null
        : narrowed<RuntimeParamDanger>(
            wire.danger,
            RUNTIME_PARAM_DANGERS,
            '运行参数危险方向',
          ),
    value: wire.value,
    defaultValue: wire.default_value,
    overridden: wire.is_overridden,
    updatedBy: wire.updated_by,
    updatedByName: wire.updated_by_name ?? null,
    updatedAt: wire.updated_at,
    previousValue: wire.previous_value,
  }
}
