/** @fileoverview 预检只读 Modbus 地址并给出对应的平台数据类型，见 ADR-0056。 */
import type { CollectDataType } from '@dt/contracts'

const formats = new Map<string, { width: number; type: CollectDataType }>([
  ['bool', { width: 1, type: 'bool' }],
  ['int16', { width: 1, type: 'int' }],
  ['uint16', { width: 1, type: 'int' }],
  ['int32', { width: 2, type: 'int' }],
  ['uint32', { width: 2, type: 'int' }],
  ['float32', { width: 2, type: 'float' }],
  ['float64', { width: 4, type: 'float' }],
])

type AddressCheck =
  { dataType: CollectDataType; error: null } | { dataType: null; error: string }

function invalid(error: string): AddressCheck {
  return { dataType: null, error }
}

/** 核对零基偏移与值宽度。@param raw 偏移 @param width 解码宽度 */
function offsetProblem(raw: string, width: number): string | null {
  const digits = raw.trim()
  if (!/^[+-]?\d(?:_?\d)*$/.test(digits)) return '地址偏移必须是十进制整数'
  const offset = Number(digits.replaceAll('_', ''))
  if (offset < 0 || offset > 65535) return '地址偏移必须在 0..65535'
  return offset + width > 65536 ? '多寄存器值越过地址上限' : null
}

const bitAreas = new Set(['coil', 'discrete'])
const registerAreas = new Set(['holding', 'input'])

function areaProblem(area: string, type: CollectDataType): string | null {
  if (bitAreas.has(area)) return type === 'bool' ? null : '位区域只能读取 bool'
  if (registerAreas.has(area))
    return type === 'bool' ? '寄存器区域不能按 bool 解码' : null
  return '地址区域或值类型不受支持'
}

/** 从区域、零基偏移和解码类型推导配置类型。@param address 表单或 CSV 的寻址串 */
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
