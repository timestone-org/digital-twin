/** @fileoverview 按 OPC UA 数据类型校验与解析节点初值及写入值。 */
import type { OpcuaDataType } from '@dt/contracts'

// 支持创建的节点数据类型列表
export const CREATABLE_DATA_TYPES: readonly OpcuaDataType[] = [
  'boolean',
  'int32',
  'int64',
  'float',
  'double',
  'string',
  'byte_string',
]

/** 节点值解析结果及可选错误信息。 */
export interface ParsedInitialValue {
  value: string | number | boolean | undefined
  error: string | null
}

/**
 * 按指定数据类型解析输入的节点值文本。
 * @param raw 用户输入的原始文本
 * @param dataType 目标节点数据类型
 */
export function parseInitialValue(
  raw: string,
  dataType: OpcuaDataType,
): ParsedInitialValue {
  if (!CREATABLE_DATA_TYPES.includes(dataType))
    return { value: undefined, error: '本部署尚不支持此数据类型' }
  if (raw === '') return { value: undefined, error: null }
  if (dataType === 'string' || dataType === 'byte_string')
    return { value: raw, error: null }
  const text = raw.trim()
  if (text === '') return { value: undefined, error: null }
  if (dataType === 'boolean') return parseBoolean(text)
  if (dataType === 'int32' || dataType === 'int64')
    return parseInteger(text, dataType)
  return parseReal(text, dataType)
}

/**
 * 解析布尔类型节点值文本。
 * @param text 去空白后的输入文本
 */
function parseBoolean(text: string): ParsedInitialValue {
  if (text === 'true' || text === 'false')
    return { value: text === 'true', error: null }
  return { value: undefined, error: '布尔值请输入 true 或 false' }
}

/**
 * 解析并校验浮点类型节点值文本。
 * @param text 去空白后的输入文本
 * @param dataType 目标浮点数据类型
 */
function parseReal(text: string, dataType: OpcuaDataType): ParsedInitialValue {
  const value = Number(text)
  if (
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ||
    !Number.isFinite(value)
  )
    return { value: undefined, error: '数值请输入有限数字' }
  if (dataType === 'float' && !Number.isFinite(Math.fround(value)))
    return { value: undefined, error: 'float 值超出有限32位浮点范围' }
  return { value, error: null }
}

/**
 * 解析并校验整数类型节点值文本。
 * @param text 去空白后的输入文本
 * @param dataType 目标整数数据类型
 */
function parseInteger(
  text: string,
  dataType: 'int32' | 'int64',
): ParsedInitialValue {
  const value = Number(text)
  if (!/^[+-]?\d+$/.test(text) || !Number.isSafeInteger(value))
    return {
      value: undefined,
      error: '整数值须为安全整数（绝对值不超过 9007199254740991）',
    }
  if (dataType === 'int32' && (value < -2147483648 || value > 2147483647))
    return {
      value: undefined,
      error: 'int32 取值范围为 -2147483648 至 2147483647',
    }
  return { value, error: null }
}
