/** @fileoverview 只读 Modbus 寻址串校验与平台数据类型推导。 */
import type { CollectDataType } from '@dt/contracts'

// Modbus 解码类型对应的寄存器/位宽度与平台数据类型
const formats = new Map<string, { width: number; type: CollectDataType }>([
  ['bool', { width: 1, type: 'bool' }],
  ['int16', { width: 1, type: 'int' }],
  ['uint16', { width: 1, type: 'int' }],
  ['int32', { width: 2, type: 'int' }],
  ['uint32', { width: 2, type: 'int' }],
  ['float32', { width: 2, type: 'float' }],
  ['float64', { width: 4, type: 'float' }],
])

/** Modbus 寻址串校验结果。 */
type AddressCheck =
  { dataType: CollectDataType; error: null } | { dataType: null; error: string }

/**
 * 构造校验失败的结果对象。
 * @param error 错误说明
 */
function invalid(error: string): AddressCheck {
  return { dataType: null, error }
}

/**
 * 核对零基地址偏移与解码宽度的合法性。
 * @param raw 原始偏移文本
 * @param width 解码占用宽度
 */
function offsetProblem(raw: string, width: number): string | null {
  const digits = raw.trim()
  if (!/^[+-]?\d(?:_?\d)*$/.test(digits)) return '地址偏移必须是十进制整数'
  const offset = Number(digits.replaceAll('_', ''))
  if (offset < 0 || offset > 65535) return '地址偏移必须在 0..65535'
  return offset + width > 65536 ? '多寄存器值越过地址上限' : null
}

const bitAreas = new Set(['coil', 'discrete']) // 位寻址区域集合
const registerAreas = new Set(['holding', 'input']) // 寄存器寻址区域集合

/**
 * 核对地址区域与推导数据类型是否匹配。
 * @param area 地址区域名称
 * @param type 推导出的平台数据类型
 */
function areaProblem(area: string, type: CollectDataType): string | null {
  if (bitAreas.has(area)) return type === 'bool' ? null : '位区域只能读取 bool'
  if (registerAreas.has(area))
    return type === 'bool' ? '寄存器区域不能按 bool 解码' : null
  return '地址区域或值类型不受支持'
}

/**
 * 校验 Modbus 寻址串并推导对应的平台数据类型。
 * @param address 待校验的寻址串
 */
export function checkModbusAddress(address: string): AddressCheck {
  const [area = '', raw = '', kind = '', extra] = address
    .trim()
    .toLowerCase()
    .split(':')
  if (!kind || extra !== undefined)
    return invalid('地址必须是 区域:零基偏移:解码类型')
  const format = formats.get(kind)
  if (!format) return invalid('地址区域或值类型不受支持')
  const problem =
    areaProblem(area, format.type) ?? offsetProblem(raw, format.width)
  return problem ? invalid(problem) : { dataType: format.type, error: null }
}
