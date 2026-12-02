// @vitest-environment node
/** @fileoverview 本地绑定表的格式往返、文本编码与拒绝路径。 */
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import type {
  OfflineBindingPoint,
  OfflineBindingSlot,
} from '@/pages/DashboardEditor/scripts/offlineBindingTypes'
import {
  exportOfflineBindingCsv,
  exportOfflineBindingWorkbook,
  readOfflineBindingFile,
} from '@/pages/DashboardEditor/scripts/offlineBindingWorkbook'

const DASHBOARD_ID = '0192f0c0-0000-7000-8000-00000000dc00'
const NODE_ID = '0192f0c0-0000-7000-8000-00000000dc01'
const EXISTING_NODE_KEY = '0192f0c0-0000-7000-8000-00000000abcd:existing'
const SLOT: OfflineBindingSlot = {
  nodeId: NODE_ID,
  fieldKey: 'anchorValues[0].value',
  entityId: '001',
  nodeLabel: '=名称,"引号"\n下一行',
  slotLabel: '孪生 · 出口温度',
  sourceKind: 'opcua',
  dataType: 'number',
  currentNodeKey: EXISTING_NODE_KEY,
}
const POINT: OfflineBindingPoint = {
  sourceCode: 'line-1',
  sourceName: '一号线',
  pointCode: '001',
  name: '出口温度',
  description: '一号线读数',
  unit: '°C',
  dataType: 'float',
  archiveEnabled: true,
  nodeKey: '0192f0c0-0000-7000-8000-00000000abcd:001',
}
const TEMPLATE = {
  dashboardId: DASHBOARD_ID,
  dashboardVersion: 2,
  slots: [SLOT],
  points: [POINT],
}

async function openExport() {
  const blob = await exportOfflineBindingWorkbook(TEMPLATE)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(await blob.arrayBuffer())
  return book
}

async function editExport(edit: (sheet: ExcelJS.Worksheet) => void) {
  const book = await openExport()
  const sheet = book.getWorksheet('待绑定')
  if (sheet === undefined) throw new Error('测试工作簿缺少待绑定工作表')
  edit(sheet)
  const buffer = new Uint8Array(await book.xlsx.writeBuffer())
  return new File([buffer], '绑定表.xlsx')
}

it('导出点位目录和空白待绑定列，保留识别信息与原绑定供核对', async () => {
  const book = await openExport()
  expect(book.worksheets.map((sheet) => sheet.name)).toEqual([
    '待绑定',
    '服务器点位',
  ])
  expect(book.getWorksheet('服务器点位')?.getRow(2).values).toEqual([
    undefined,
    'line-1',
    '一号线',
    '001',
    '出口温度',
    '一号线读数',
    'float',
    '°C',
    '是',
    POINT.nodeKey,
  ])
  expect(book.getWorksheet('待绑定')?.getCell('J2').value).toBe(
    EXISTING_NODE_KEY,
  )
  expect(book.getWorksheet('待绑定')?.getCell('L2').numFmt).toBe('@')
  expect(await readOfflineBindingFile(await editExport(() => {}))).toEqual([])
})

it('读取 XLSX 中的文本编码和锁定的原始实体 ID', async () => {
  const file = await editExport((sheet) => {
    sheet.getCell('K2').value = 'line-1'
    sheet.getCell('L2').value = '001'
    sheet.getCell('F2').value = { formula: '1+1', result: 2 }
  })
  expect(await readOfflineBindingFile(file)).toEqual([
    {
      dashboardId: DASHBOARD_ID,
      dashboardVersion: 2,
      nodeId: NODE_ID,
      fieldKey: 'anchorValues[0].value',
      entityId: '001',
      targetSourceCode: 'line-1',
      targetPointCode: '001',
      rowNumber: 2,
    },
  ])
})

it.each([
  ['L2', 1, /第 2 行.*目标点位编码.*文本/],
  ['L2', { formula: '"001"', result: '001' }, /第 2 行.*目标点位编码.*文本/],
  ['B2', -1, /第 2 行.*大屏版本无效/],
  ['C2', '', /第 2 行.*缺少.*节点ID/],
  ['D1', '未知列名', /缺少列.*绑定槽/],
  ['K1', '目标点位编码', /表头.*重复/],
] satisfies [string, ExcelJS.CellValue, RegExp][])(
  '拒绝 XLSX %s 的非法值',
  async (cell, value, message) => {
    const file = await editExport((sheet) => {
      sheet.getCell('K2').value = 'line-1'
      sheet.getCell(cell).value = value
    })
    await expect(readOfflineBindingFile(file)).rejects.toThrow(message)
  },
)

it('CSV 模板防公式并保留引号、换行与目标点位编码文本', async () => {
  const csv = exportOfflineBindingCsv(TEMPLATE)
  expect(csv).toMatch(/^\uFEFF大屏ID,大屏版本,节点ID,绑定槽,实体ID,/)
  expect(csv).toContain('"\'=名称,""引号""\n下一行"')
  const edited = csv.replace(/,,\r\n$/, ',line-1,"00,1"\r\n')
  expect(
    await readOfflineBindingFile(new File([edited], '绑定表.csv')),
  ).toEqual([
    {
      dashboardId: DASHBOARD_ID,
      dashboardVersion: 2,
      nodeId: NODE_ID,
      fieldKey: 'anchorValues[0].value',
      entityId: '001',
      targetSourceCode: 'line-1',
      targetPointCode: '00,1',
      rowNumber: 2,
    },
  ])
})

it('按列名读 CSV，可省略说明列并保留未填完整的操作供预检', async () => {
  const csv = [
    '目标点位编码,节点ID,大屏ID,目标数据源编码,绑定槽,实体ID,大屏版本',
    `,${NODE_ID},${DASHBOARD_ID},line-1,anchorValues[0].value,,2`,
    '',
  ].join('\n')
  expect(await readOfflineBindingFile(new File([csv], '调整列序.csv'))).toEqual(
    [
      {
        dashboardId: DASHBOARD_ID,
        dashboardVersion: 2,
        nodeId: NODE_ID,
        fieldKey: 'anchorValues[0].value',
        entityId: '',
        targetSourceCode: 'line-1',
        targetPointCode: '',
        rowNumber: 2,
      },
    ],
  )
})

it.each([
  [new File(['x'], '绑定表.xls'), /请选择/],
  [new File([new Uint8Array(5_000_001)], '绑定表.csv'), /不能超过 5 MB/],
  [new File([new Uint8Array([255])], '绑定表.csv'), /编码无效/],
  [new File(['"缺少末引号'], '绑定表.csv'), /第 1 行格式错误/],
  [new File([''], '绑定表.csv'), /是空的/],
  [new File(['错误文件'], '绑定表.xlsx'), /损坏/],
] satisfies [File, RegExp][])(
  '拒绝无法读取的绑定文件 %s',
  async (file, message) => {
    await expect(readOfflineBindingFile(file)).rejects.toThrow(message)
  },
)
