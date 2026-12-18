/** @fileoverview 合并 CSV 填写项与已有点位的地址、数据类型，给出行级预检结果。 */
import type {
  CollectPoint,
  CollectProtocol,
  CollectPointImportItemInput,
} from '@dt/contracts'
import { checkModbusAddress } from './modbusAddress'
import {
  checkS7Address,
  formatS7Address,
  parseClassicS7Notation,
} from './s7Address'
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
  if (protocol === 'modbus_tcp') return modbusRow(row, item, stored)
  if (protocol === 's7') return s7Row(row, item, stored)
  return row
}

function s7Row(
  source: ParsedRow,
  item: CollectPointImportItemInput,
  stored: CollectPoint | undefined,
): ParsedRow {
  const row: ParsedRow = { ...source, item, error: null }
  if (item.address === undefined && item.data_type === undefined) return row
  const effective = { ...stored, ...item }
  const address = effective.address ?? ''
  const checked = checkS7Address(address)
  if (checked.error !== null) {
    const classic = parseClassicS7Notation(address)
    if (classic !== null) {
      const suggested = formatS7Address(classic)
      return {
        ...row,
        item: null,
        error: `检测到西门子经典记法「${address}」，请改写为规范寻址串（如 ${suggested}）`,
      }
    }
    return { ...row, item: null, error: checked.error }
  }
  const declared = effective.data_type
  if (declared !== undefined && declared !== checked.dataType)
    return {
      ...row,
      item: null,
      error: `S7 寻址串要求数据类型 ${checked.dataType}，当前为 ${declared}`,
    }
  return row
}

function modbusRow(
  source: ParsedRow,
  item: CollectPointImportItemInput,
  stored: CollectPoint | undefined,
): ParsedRow {
  const row: ParsedRow = { ...source, item, error: null }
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
