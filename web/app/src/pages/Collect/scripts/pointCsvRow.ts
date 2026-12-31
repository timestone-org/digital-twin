/** @fileoverview 结合现有点位与协议规则对单行 CSV 解析结果执行预检。 */
import type {
  CollectPoint,
  CollectProtocol,
  CollectPointImportItemInput,
} from '@dt/contracts'
import { validateHttpPointer } from './httpPointMapping'
import { checkModbusAddress } from './modbusAddress'
import {
  checkS7Address,
  formatS7Address,
  parseClassicS7Notation,
} from './s7Address'
import type { ParsedRow } from './pointCsv'

/**
 * 结合现有点位与目标协议对单行导入数据执行预检。
 * @param row 单行解析结果
 * @param stored 同编码已存在的点位记录
 * @param protocol 数据源采集协议
 */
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
  if (protocol === 'http') return httpRow(row, item)
  return row
}

/**
 * 按 HTTP 协议规则核对单行 JSON Pointer 寻址串。
 * @param source 原始解析行
 * @param item 待提交点位字段
 */
function httpRow(
  source: ParsedRow,
  item: CollectPointImportItemInput,
): ParsedRow {
  const row: ParsedRow = { ...source, item, error: null }
  if (item.address === undefined) return row
  const error = validateHttpPointer(item.address)
  if (error !== null) return { ...row, item: null, error }
  return row
}

/**
 * 按 S7 协议规则核对单行地址与数据类型兼容性。
 * @param source 原始解析行
 * @param item 待提交点位字段
 * @param stored 同编码已存在的点位记录
 */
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

/**
 * 按 Modbus 协议规则核对单行地址与数据类型兼容性。
 * @param source 原始解析行
 * @param item 待提交点位字段
 * @param stored 同编码已存在的点位记录
 */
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
  return row
}
