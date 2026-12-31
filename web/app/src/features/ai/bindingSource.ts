/** @fileoverview 助手绑定来源转换，保留绑定身份并清理旧来源配置。 */
import type { AssistantToolCall, BindingPayload } from '@dt/contracts'

import { historyDetail } from './historyBinding'

/** 可由助手写入的数据来源类型。 */
export type WritableSourceKind = 'opcua' | 'static'

/**
 * 按工具调用参数更新绑定数据来源，保留既有绑定身份并清理旧配置。
 * @param base 待更新的基础绑定对象
 * @param call 助手工具调用信息
 * @param allowSeries 是否允许写入历史序列来源
 */
export function withSource(
  base: BindingPayload,
  call: AssistantToolCall,
  allowSeries = false,
): BindingPayload {
  const clean = { ...base, computeJson: null, detailJson: null }
  const kind = call.arguments.source_kind
  if (allowSeries && (kind === 'archive' || kind === 'dataset')) {
    return {
      ...clean,
      sourceKind: kind,
      nodeKey: null,
      staticValueJson: null,
      detailJson: historyDetail(call, kind),
    }
  }
  return sourceKindOf(call) === 'static'
    ? asConstant(clean, call)
    : asPoint(clean, call)
}

/**
 * 将绑定更新为实时点位来源。
 * @param base 已清理旧配置的基础绑定对象
 * @param call 助手工具调用信息
 */
function asPoint(
  base: BindingPayload,
  call: AssistantToolCall,
): BindingPayload {
  return {
    ...base,
    sourceKind: 'opcua',
    nodeKey: textArg(call, 'node_key'),
    staticValueJson: null,
  }
}

/**
 * 将绑定更新为非空静态常量来源。
 * @param base 已清理旧配置的基础绑定对象
 * @param call 助手工具调用信息
 */
function asConstant(
  base: BindingPayload,
  call: AssistantToolCall,
): BindingPayload {
  const value = call.arguments.value
  if (value === undefined || value === null) {
    throw new Error('写常量要给 value，且不能是 null')
  }
  return {
    ...base,
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: value,
  }
}

/**
 * 解析并校验调用参数中的数据来源类型，默认实时点位。
 * @param call 助手工具调用信息
 */
function sourceKindOf(call: AssistantToolCall): WritableSourceKind {
  const given: unknown = call.arguments.source_kind
  if (given === undefined || given === 'opcua') return 'opcua'
  if (given === 'static') return 'static'
  const named = typeof given === 'string' ? given : '这个'
  throw new Error(
    `助手仅支持写入 opcua 和 static 类型的绑定，无法识别来源 ${named}`,
  )
}

/**
 * 读取必需的非空字符串参数。
 * @param call 助手工具调用信息
 * @param name 参数名
 */
function textArg(call: AssistantToolCall, name: string): string {
  const given = call.arguments[name]
  if (typeof given !== 'string' || given === '') {
    throw new Error(`${call.name} 少了参数 ${name}`)
  }
  return given
}
