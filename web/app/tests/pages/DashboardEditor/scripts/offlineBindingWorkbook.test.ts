// @vitest-environment node
/**
 * @fileoverview 验证本地绑定表模板导出与导入解析在工作簿和表格格式中的
 * 文本编码保留、往返一致性以及非法输入拒绝行为。
 */
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import type {
  OfflineBindingPoint,
  OfflineBindingSlot,
  OfflineDatasetColumn,
} from '@/pages/DashboardEditor/scripts/offlineBindingTypes'
import {
  exportOfflineBindingCsv,
  exportOfflineBindingWorkbook,
  readOfflineBindingFile,
} from '@/pages/DashboardEditor/scripts/offlineBindingWorkbook'

// 测试用大屏标识
const DASHBOARD_ID = '0192f0c0-0000-7000-8000-00000000dc00'
// 测试用节点标识
const NODE_ID = '0192f0c0-0000-7000-8000-00000000dc01'
// 测试用已有绑定点位键
const EXISTING_NODE_KEY = '0192f0c0-0000-7000-8000-00000000abcd:existing'
// 测试用待绑定槽位样本
const SLOT: OfflineBindingSlot = {
  nodeId: NODE_ID,
  fieldKey: 'anchorValues[0].value',
  entityId: '001',
  nodeLabel: '=名称,"引号"\n下一行',
  slotLabel: '孪生 · 出口温度',
  sourceKind: 'opcua',
  dataType: 'number',
  currentNodeKey: EXISTING_NODE_KEY,
  currentDatasetKey: null,
}
// 测试用点位目录样本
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
// 测试用台账列目录样本
const DATASET_COLUMN: OfflineDatasetColumn = {
  tableCode: 'energy',
  tableName: '能耗日报',
  columnKey: 'sum',
  name: '日能耗合计',
  unit: 'kWh',
  dataType: 'number',
  source: 'formula',
  datasetKey: 'ds:energy:sum',
}
// 测试用点位模板导出输入
const TEMPLATE = {
  dashboardId: DASHBOARD_ID,
  dashboardVersion: 2,
  slots: [SLOT],
  points: [POINT],
}
// 测试用台账模板导出输入
const DATASET_TEMPLATE = {
  ...TEMPLATE,
  slots: [
    {
      ...SLOT,
      sourceKind: 'dataset',
      currentNodeKey: null,
      currentDatasetKey: 'ds:energy:previous',
    },
  ] satisfies OfflineBindingSlot[],
  datasetColumns: [DATASET_COLUMN],
}

/**
 * 导出并重新读取绑定工作簿对象。
 * @param input 模板导出参数
 */
async function openExport(
  input: Parameters<typeof exportOfflineBindingWorkbook>[0] = TEMPLATE,
) {
  const blob = await exportOfflineBindingWorkbook(input)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(await blob.arrayBuffer())
  return book
}

/**
 * 基于导出的工作簿执行修改并封装为待导入文件。
 * @param edit 对待绑定工作表的编辑回调
 * @param input 模板导出参数
 */
async function editExport(
  edit: (sheet: ExcelJS.Worksheet) => void,
  input?: Parameters<typeof exportOfflineBindingWorkbook>[0],
) {
  const book = await openExport(input)
  const sheet = book.getWorksheet('待绑定')
  if (sheet === undefined) throw new Error('测试工作簿缺少待绑定工作表')
  edit(sheet)
  const buffer = new Uint8Array(await book.xlsx.writeBuffer())
  return new File([buffer], '绑定表.xlsx')
}

/** 验证导出工作簿包含点位目录、识别信息与原绑定。 */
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

/** 验证解析工作簿中的文本编码和原始实体标识。 */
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

/** 验证台账列目录导出与工作簿往返解析。 */
it('导出服务器台账列目录，支持 Excel 最新值绑定的往返', async () => {
  const book = await openExport(DATASET_TEMPLATE)
  const sheet = book.getWorksheet('待绑定')
  expect(sheet?.getCell('H2').value).toBe('台账最新值')
  expect(sheet?.getCell('J2').value).toBe('ds:energy:previous')
  expect(sheet?.getCell('M1').value).toBe('目标台账编码')
  expect(sheet?.getCell('N1').value).toBe('目标列标识')
  expect(book.getWorksheet('服务器台账列')?.getRow(2).values).toEqual([
    undefined,
    'energy',
    '能耗日报',
    'sum',
    '日能耗合计',
    'number',
    'kWh',
    '公式',
    'ds:energy:sum',
  ])
  const file = await editExport((target) => {
    target.getCell('M2').value = 'energy'
    target.getCell('N2').value = 'sum'
  }, DATASET_TEMPLATE)
  expect(await readOfflineBindingFile(file)).toEqual([
    {
      dashboardId: DASHBOARD_ID,
      dashboardVersion: 2,
      nodeId: NODE_ID,
      fieldKey: 'anchorValues[0].value',
      entityId: '001',
      targetSourceCode: '',
      targetPointCode: '',
      targetDatasetCode: 'energy',
      targetColumnKey: 'sum',
      rowNumber: 2,
    },
  ])
})

/** 验证空目录仍导出对应工作表列头。 */
it('只导出调用方提供的目录，空目录仍有列头', async () => {
  const book = await openExport({
    dashboardId: DASHBOARD_ID,
    dashboardVersion: 2,
    slots: [],
    datasetColumns: [],
  })
  expect(book.worksheets.map((sheet) => sheet.name)).toEqual([
    '待绑定',
    '服务器台账列',
  ])
  expect(book.getWorksheet('服务器台账列')?.getCell('A1').value).toBe(
    '台账编码',
  )
  expect(book.getWorksheet('服务器台账列')?.rowCount).toBe(1)
})

/** 验证缺少台账列的旧工作簿模板仍可导入点位。 */
it('识别旧 Excel 模板，缺少台账列时仍可导入点位', async () => {
  const file = await editExport((sheet) => {
    sheet.spliceColumns(13, 2)
    sheet.getCell('K2').value = 'line-1'
    sheet.getCell('L2').value = '001'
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

/**
 * 验证工作簿指定单元格存在非法值时被拒绝。
 * @param cell 目标单元格地址
 * @param value 注入的非法单元格值
 * @param message 预期报错匹配模式
 */
it.each([
  ['L2', 1, /第 2 行.*目标点位编码.*文本/],
  ['L2', { formula: '"001"', result: '001' }, /第 2 行.*目标点位编码.*文本/],
  ['B2', -1, /第 2 行.*大屏版本无效/],
  ['C2', '', /第 2 行.*缺少.*节点ID/],
  ['D1', '未知列名', /缺少列.*绑定槽/],
  ['K1', '目标点位编码', /表头.*重复/],
  ['N1', null, /台账.*目标列标识/],
  ['N2', 1, /第 2 行.*目标列标识.*文本/],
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

/** 验证逗号分隔模板防公式转义与特殊字符往返解析。 */
it('CSV 模板防公式并保留引号、换行与目标点位编码文本', async () => {
  const csv = exportOfflineBindingCsv(TEMPLATE)
  expect(csv).toMatch(/^\uFEFF大屏ID,大屏版本,节点ID,绑定槽,实体ID,/)
  expect(csv).toContain('"\'=名称,""引号""\n下一行"')
  const edited = csv.replace(/,,,,\r\n$/, ',line-1,"00,1",,\r\n')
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

/**
 * 验证解析逗号分隔模板中的台账列或混填记录供预览。
 * @param _ 用例标签
 * @param cells 待替换的目标列文本
 * @param targetSourceCode 预期数据源编码
 * @param targetPointCode 预期点位编码
 * @param targetColumnKey 预期台账列标识
 */
it.each([
  ['台账列', ',,,energy,sum', '', '', 'sum'],
  ['混填或未填完整', ',line-1,001,energy,', 'line-1', '001', ''],
])(
  '读取 CSV 的%s操作供预览',
  async (_, cells, targetSourceCode, targetPointCode, targetColumnKey) => {
    const csv = exportOfflineBindingCsv(DATASET_TEMPLATE)
    expect(csv).toContain('目标点位编码,目标台账编码,目标列标识\r\n')
    const edited = csv.replace(/,,,,\r\n$/, `${cells}\r\n`)
    expect(
      await readOfflineBindingFile(new File([edited], '台账绑定表.csv')),
    ).toEqual([
      {
        dashboardId: DASHBOARD_ID,
        dashboardVersion: 2,
        nodeId: NODE_ID,
        fieldKey: 'anchorValues[0].value',
        entityId: '001',
        targetSourceCode,
        targetPointCode,
        targetDatasetCode: 'energy',
        targetColumnKey,
        rowNumber: 2,
      },
    ])
  },
)

/** 验证逗号分隔文件按列名匹配并保留不完整操作供预检。 */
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

/**
 * 验证格式、大小或编码异常的绑定文件被拒绝。
 * @param file 待测绑定文件对象
 * @param message 预期报错匹配模式
 */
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
