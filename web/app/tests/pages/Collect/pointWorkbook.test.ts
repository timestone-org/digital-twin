/** @fileoverview Excel（.xlsx）模板生成、工作簿解析往返、S7 经典记法提示与异常行导出测试。 */
import { describe, expect, it } from 'vitest'
import type { CollectPoint, CollectProtocol } from '@dt/contracts'
import ExcelJS from 'exceljs'

import {
  errorRowsToCsv,
  parsePointCsv,
  templateCsv,
} from '@/pages/Collect/scripts/pointCsv'
import { checkCsvRow } from '@/pages/Collect/scripts/pointCsvRow'
import {
  buildPointsExportWorkbook,
  buildPointTemplateWorkbook,
  parsePointWorkbookBuffer,
  POINT_SHEET_NAME,
  workbookSampleRows,
} from '@/pages/Collect/scripts/pointWorkbook'

/**
 * 复制字节数组为独立 ArrayBuffer。
 * @param bytes 待复制的字节视图
 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/** Excel 工作簿模板生成与导入解析往返契约。 */
describe('Excel 模板生成与解析往返', () => {
  /** 验证各协议 Excel 模板导出后可完整解析并通过行级校验。 */
  it.each<CollectProtocol>(['s7', 'modbus_tcp', 'http', 'opcua'])(
    '%s 协议 Excel 模板可完整往返解析并通过行级校验',
    async (protocol) => {
      const bytes = await buildPointTemplateWorkbook(protocol)
      const book = new ExcelJS.Workbook()
      await book.xlsx.load(toArrayBuffer(bytes))
      expect(book.getWorksheet(POINT_SHEET_NAME)).toBeDefined()
      expect(book.getWorksheet('填写说明')).toBeDefined()

      const parsed = await parsePointWorkbookBuffer(toArrayBuffer(bytes))
      expect(parsed.fatal).toBeNull()
      expect(parsed.rows).toHaveLength(workbookSampleRows(protocol).length)
      for (const row of parsed.rows) {
        expect(row.error).toBeNull()
        const checked = checkCsvRow(row, undefined, protocol)
        expect(checked.error).toBeNull()
      }
    },
  )

  /** 验证现有点位导出为 Excel 后再解析可还原原始配置。 */
  it('现有点位导出为 Excel 后可原样导回', async () => {
    const points: CollectPoint[] = [
      {
        id: 'p1',
        source_id: 's1',
        node_key: 's1:oven_temp',
        code: 'oven_temp',
        name: '炉膛温度',
        description: '1号温区',
        address: 'DB10:0:float32',
        data_type: 'float',
        unit: '℃',
        sampling_interval_ms: 1000,
        deadband: 0.5,
        archive_enabled: true,
        archive_max_interval_ms: 60_000,
        archive_retention_days: 90,
        created_at: '2026-12-18T00:00:00Z',
        updated_at: '2026-12-18T00:00:00Z',
      },
      {
        id: 'p2',
        source_id: 's1',
        node_key: 's1:line_run',
        code: 'line_run',
        name: '=运行状态',
        description: null,
        address: 'DB10:4.0:bool',
        data_type: 'bool',
        unit: null,
        sampling_interval_ms: 500,
        deadband: 0,
        archive_enabled: false,
        archive_max_interval_ms: 30_000,
        archive_retention_days: null,
        created_at: '2026-12-18T00:00:00Z',
        updated_at: '2026-12-18T00:00:00Z',
      },
    ]
    const bytes = await buildPointsExportWorkbook(points, 's7')
    const parsed = await parsePointWorkbookBuffer(toArrayBuffer(bytes))
    expect(parsed.fatal).toBeNull()
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.rows[0]?.item).toEqual({
      code: 'oven_temp',
      name: '炉膛温度',
      description: '1号温区',
      address: 'DB10:0:float32',
      data_type: 'float',
      unit: '℃',
      sampling_interval_ms: 1000,
      deadband: 0.5,
      archive_enabled: true,
      archive_max_interval_ms: 60_000,
      archive_retention_days: 90,
    })
    expect(parsed.rows[1]?.item).toEqual({
      code: 'line_run',
      name: '=运行状态',
      address: 'DB10:4.0:bool',
      data_type: 'bool',
      sampling_interval_ms: 500,
      deadband: 0,
      archive_enabled: false,
      archive_max_interval_ms: 30_000,
    })
  })

  /** 验证损坏的非压缩文件被拒绝并返回可读错误。 */
  it('损坏的非 ZIP 文件会被拦截并给出可读错误', async () => {
    const broken = new TextEncoder().encode('not-a-valid-xlsx-file').buffer
    const parsed = await parsePointWorkbookBuffer(broken)
    expect(parsed.rows).toEqual([])
    expect(parsed.fatal).toContain('Excel')
  })

  /** 验证缺少必填列或仅有表头的工作簿会被准确拒绝。 */
  it('缺少必填表头或仅有表头的自定义工作簿会被准确拒绝', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Sheet1')
    sheet.addRow(['名称', '寻址串'])
    sheet.addRow(['温度', 'DB10:0:float32'])
    const bytes = new Uint8Array(await book.xlsx.writeBuffer())
    const parsed = await parsePointWorkbookBuffer(toArrayBuffer(bytes))
    expect(parsed.fatal).toContain('表头缺少必填列')

    const headerOnly = new ExcelJS.Workbook()
    headerOnly.addWorksheet('Custom').addRow(['点位编码', '名称', '寻址串'])
    const headerOnlyBytes = new Uint8Array(await headerOnly.xlsx.writeBuffer())
    const emptyParsed = await parsePointWorkbookBuffer(
      toArrayBuffer(headerOnlyBytes),
    )
    expect(emptyParsed.fatal).toBe('文件仅包含表头，未找到数据行')
  })

  /** 验证支持解析富文本与带缓存结果的公式单元格并保留行号。 */
  it('支持解析富文本与带缓存结果的公式单元格，并保留工作表真实行号', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('CustomSheet')
    sheet.addRow(['code', 'name', 'address', 'data_type', 'archive_enabled'])
    sheet.addRow([
      { richText: [{ text: 'pt_' }, { text: '01' }] },
      { formula: '"温" & "度"', result: '温度' },
      'DB10:0:float32',
      'float',
      true,
    ])
    const bytes = new Uint8Array(await book.xlsx.writeBuffer())
    const parsed = await parsePointWorkbookBuffer(toArrayBuffer(bytes))
    expect(parsed.fatal).toBeNull()
    expect(parsed.rows[0]?.line).toBe(2)
    expect(parsed.rows[0]?.item).toMatchObject({
      code: 'pt_01',
      name: '温度',
      address: 'DB10:0:float32',
      data_type: 'float',
      archive_enabled: true,
    })
  })
})

/** 协议模板补充规则与异常行导出契约。 */
describe('协议模板与异常行导出补充', () => {
  /** 验证 HTTP CSV 模板提供合法的 JSON Pointer 示例。 */
  it('HTTP CSV 模板提供合法 JSON Pointer 样例', () => {
    const parsed = parsePointCsv(templateCsv('http'))
    expect(parsed.fatal).toBeNull()
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.rows[0]?.item?.address).toBe('/data/outlet_temp')
    expect(parsed.rows[1]?.item?.address).toBe('/data/running')
  })

  /** 验证 S7 导入校验识别经典记法并提示规范地址格式。 */
  it('S7 批量导入识别西门子经典记法并给出规范寻址串改写建议', () => {
    const classicFloat = checkCsvRow(
      {
        line: 2,
        item: { code: 'p1', name: '温度', address: 'DB10.DBD8' },
        error: null,
      },
      undefined,
      's7',
    )
    expect(classicFloat.item).toBeNull()
    expect(classicFloat.error).toContain('经典记法')
    expect(classicFloat.error).toContain('DB10:8:float32')

    const classicBit = checkCsvRow(
      {
        line: 3,
        item: { code: 'p2', name: '运行', address: 'DB10.DBX4.3' },
        error: null,
      },
      undefined,
      's7',
    )
    expect(classicBit.error).toContain('DB10:4.3:bool')
  })

  /** 验证异常行 CSV 包含表头、行号与公式注入防护前缀。 */
  it('异常行 CSV 导出包含表头、行号与防公式注入保护', () => {
    const csv = errorRowsToCsv([
      {
        line: 5,
        code: 'bad_pt',
        name: '=SUM(A1)',
        address: 'DB10.DBD0',
        error: '检测到西门子经典记法',
      },
    ])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('行号,点位编码,名称,寻址串,问题说明')
    expect(csv).toContain("'=SUM(A1)")
    expect(csv).toContain('5,bad_pt')
  })
})
