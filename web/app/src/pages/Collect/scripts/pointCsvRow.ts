/** @fileoverview 合并 CSV 填写项与已有点位的地址、数据类型，给出行级预检结果。 */
import type {
  CollectPoint,
  CollectProtocol,
  CollectPointImportItemInput,
} from '@dt/contracts'
import { checkModbusAddress } from './modbusAddress'
import type { ParsedRow } from './pointCsv'

export function checkCsvRow(
  row: ParsedRow,
  stored: CollectPoint | undefined,
  protocol: CollectProtocol | undefined,
): ParsedRow {
  const item = row.item
  if (item === null) return row
  if (!stored) {
    const missing = [
      item.name === undefined ? '名称' : '',
      item.address === undefined ? '寻址串' : '',
    ].filter(Boolean)
    if (missing.length)
      return {
        ...row,
        item: null,
        error: `新增点位的${missing.join('、')}不能为空`,
      }
  }
  return protocol === 'modbus_tcp' ? modbusRow(row.line, item, stored) : row
}

function modbusRow(
  line: number,
  item: CollectPointImportItemInput,
  stored: CollectPoint | undefined,
): ParsedRow {
  const row = { line, item, error: null }
  if (item.address === undefined && item.data_type === undefined) return row
  const effective = { ...stored, ...item }
  const checked = checkModbusAddress(effective.address ?? '')
  if (checked.error !== null)
    return { ...row, item: null, error: checked.error }
  const declared = effective.data_type
  if (declared !== undefined && declared !== checked.dataType)
    return {
      ...row,
      item: null,
      error: `Modbus 寻址串要求数据类型 ${checked.dataType}，当前为 ${declared}`,
    }
  // 预检之后可能有同码点位被创建。空白类型由服务端在锁定记录后决定。
  return row
}
