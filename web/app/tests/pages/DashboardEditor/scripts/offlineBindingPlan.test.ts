/** @fileoverview 离线绑定表的身份校验与仅绑定写回。 */
import type {
  BindingPayload,
  DashboardNodePayload,
  DashboardPayload,
  ModuleManifest,
} from '@dt/contracts'
import { getModule, registerBuiltinModules } from '@dt/modules'
import { beforeAll, describe, expect, it } from 'vitest'

import {
  listOfflineBindingSlots,
  planOfflineBindings,
} from '@/pages/DashboardEditor/scripts/offlineBindingPlan'
import type {
  OfflineBindingPoint,
  OfflineBindingRow,
  OfflineDatasetColumn,
} from '@/pages/DashboardEditor/scripts/offlineBindingTypes'

const DASHBOARD_ID = '0192f0c0-0000-7000-8000-000000000001' // 测试大屏标识
const SOURCE_ID = '0192f0c0-0000-7000-8000-00000000abcd' // 测试数据源标识
const NODE_ID = '0192f0c0-0000-7000-8000-000000000002' // 测试节点标识
const EXISTING = `${SOURCE_ID}:ahu-004#Temp` // 既有绑定点位键
// 测试用台账列定义
const COLUMN: OfflineDatasetColumn = {
  tableCode: 'pv-01',
  tableName: '发电台账',
  columnKey: '今日发电量',
  name: '日发电量计算',
  unit: 'kWh',
  dataType: 'number',
  source: 'formula',
  datasetKey: 'ds:pv-01:今日发电量',
}

// 测试用采集点位定义
const POINT: OfflineBindingPoint = {
  sourceCode: 'plant-opcua',
  sourceName: '现场 OPC UA',
  pointCode: '00123#Temp',
  name: '机组出风温度',
  description: null,
  unit: '°C',
  dataType: 'float',
  archiveEnabled: true,
  nodeKey: `${SOURCE_ID}:00123#Temp`,
}

// 测试用模块清单
const MANIFEST: ModuleManifest = {
  type: 'test-values',
  displayName: '设备读数',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [
    { key: 'current', label: '实时读数', dataType: 'number' },
    { key: 'curve', label: '历史曲线', dataType: 'number', isTimeSeries: true },
    { key: 'title', label: '文字', dataType: 'string' },
    { key: 'target', label: '目标读数', dataType: 'number' },
  ],
  component: () => Promise.resolve({ default: {} }),
}

/** 返回测试用模块清单。 */
const getManifest = () => MANIFEST

/**
 * 构造测试用画布节点载荷。
 *
 * @param overrides 覆盖节点默认字段的对象
 */
function node(
  overrides: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id: NODE_ID,
    dashboardId: DASHBOARD_ID,
    parentId: null,
    clientKey: null,
    moduleType: MANIFEST.type,
    x: 10,
    y: 20,
    w: 100,
    h: 50,
    zIndex: 1,
    isVisible: true,
    configJson: { __label: '送风机' },
    createdAt: '',
    updatedAt: '',
    bindings: [],
    ...overrides,
  }
}

/**
 * 构造测试用大屏载荷。
 *
 * @param nodes 大屏包含的节点列表
 */
function dashboard(nodes: DashboardNodePayload[]): DashboardPayload {
  return {
    id: DASHBOARD_ID,
    projectId: 'p1',
    name: '设备大屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: {},
    rowVersion: 5,
    schemaVersion: 2,
    isPublic: false,
    createdAt: '',
    updatedAt: '',
    nodes,
  }
}

/**
 * 构造测试用绑定载荷。
 *
 * @param fieldKey 绑定槽键名
 * @param overrides 覆盖绑定默认字段的对象
 */
function binding(
  fieldKey: string,
  overrides: Partial<BindingPayload> = {},
): BindingPayload {
  return {
    id: `existing-${fieldKey}`,
    nodeId: NODE_ID,
    fieldKey,
    sourceKind: 'opcua',
    nodeKey: EXISTING,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: { scale: 0.1 },
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

/**
 * 构造离线绑定表点位行。
 *
 * @param fieldKey 绑定槽键名
 * @param overrides 覆盖默认行字段的对象
 */
function row(
  fieldKey: string,
  overrides: Partial<OfflineBindingRow> = {},
): OfflineBindingRow {
  return {
    dashboardId: DASHBOARD_ID,
    dashboardVersion: 5,
    nodeId: NODE_ID,
    fieldKey,
    entityId: '',
    targetSourceCode: POINT.sourceCode,
    targetPointCode: POINT.pointCode,
    rowNumber: 2,
    ...overrides,
  }
}

/**
 * 生成离线绑定预览计划。
 *
 * @param screen 待绑定大屏载荷
 * @param rows 离线导入行列表
 * @param points 可用采集点位目录
 * @param columns 可用台账列目录
 */
function plan(
  screen: DashboardPayload,
  rows: OfflineBindingRow[],
  points = [POINT],
  columns = [COLUMN],
) {
  return planOfflineBindings(
    screen,
    listOfflineBindingSlots(screen.nodes, getManifest),
    points,
    rows,
    columns,
  )
}

/**
 * 构造离线绑定表台账列行。
 *
 * @param fieldKey 绑定槽键名
 * @param overrides 覆盖默认行字段的对象
 */
function datasetRow(
  fieldKey: string,
  overrides: Partial<OfflineBindingRow> = {},
): OfflineBindingRow {
  return row(fieldKey, {
    targetSourceCode: '',
    targetPointCode: '',
    targetDatasetCode: COLUMN.tableCode,
    targetColumnKey: COLUMN.columnKey,
    ...overrides,
  })
}

/** 离线绑定槽导出与筛选行为。 */
describe('离线绑定槽', () => {
  beforeAll(() => registerBuiltinModules())

  /** 验证仅导出允许调整的槽位并推导未绑定历史槽来源。 */
  it('只导出允许调整的来源，并推导未绑定历史槽的来源', () => {
    const screen = node({
      bindings: [
        binding('title', { sourceKind: 'static', staticValueJson: '现场' }),
      ],
    })
    expect(listOfflineBindingSlots([screen], getManifest)).toMatchObject([
      { fieldKey: 'current', nodeLabel: '送风机', sourceKind: 'opcua' },
      { fieldKey: 'curve', sourceKind: 'archive' },
      { fieldKey: 'target', sourceKind: 'opcua' },
    ])
  })

  /** 验证排除现有来源与槽位定义不一致的绑定行。 */
  it('排除现有来源与运行时绑定槽不符的行', () => {
    const screen = node({
      bindings: [
        binding('curve'),
        binding('current', { sourceKind: 'archive' }),
      ],
    })
    expect(
      listOfflineBindingSlots([screen], getManifest).map(
        (slot) => slot.fieldKey,
      ),
    ).toEqual(['title', 'target'])
  })

  /** 验证导出标量台账绑定并保留时序台账槽不受影响。 */
  it('导出已有的标量台账绑定，保留手工配置的台账时序槽', () => {
    const dataset = {
      sourceKind: 'dataset' as const,
      nodeKey: null,
      detailJson: { datasetKey: COLUMN.datasetKey, range: {} },
    }
    const screen = node({
      bindings: [binding('current', dataset), binding('curve', dataset)],
    })
    const slots = listOfflineBindingSlots([screen], getManifest)
    expect(slots.find(({ fieldKey }) => fieldKey === 'current')).toMatchObject({
      sourceKind: 'dataset',
      currentDatasetKey: COLUMN.datasetKey,
      currentNodeKey: null,
    })
    expect(slots.find(({ fieldKey }) => fieldKey === 'curve')).toBeUndefined()
  })

  /** 验证 2D 连线与 3D 锚点沿用实际绑定槽位与实体标识。 */
  it('沿用 2D 连线和 3D 锚点真实绑定槽及实体标识', () => {
    const twoD = node({
      id: 'two-d',
      moduleType: 'twin-2d-view',
      configJson: {
        twin2d: {
          nodes: [{ id: 'source' }, { id: 'target' }],
          edges: [
            {
              id: 'route',
              from: { nodeId: 'source' },
              to: { nodeId: 'target' },
            },
          ],
        },
      },
    })
    const threeD = node({
      id: 'three-d',
      moduleType: 'twin-view',
      configJson: { twin: { anchors: [{ id: 'supply' }] } },
      bindings: [binding('anchorValues[4].value', { nodeId: 'three-d' })],
    })
    const slots = listOfflineBindingSlots([twoD, threeD], getModule)
    expect(
      slots
        .filter((slot) => slot.entityId === 'route')
        .map((slot) => slot.fieldKey),
    ).toEqual([
      'edgeValues[0].active',
      'edgeValues[0].direction',
      'edgeValues[0].value',
    ])
    expect(slots.filter((slot) => slot.nodeId === 'three-d')).toMatchObject([
      { fieldKey: 'anchorValues[0].value', entityId: 'supply' },
    ])
  })
})

/** 离线绑定预览计划与校验行为。 */
describe('离线绑定预览', () => {
  /** 验证更新点位身份时保留历史查询参数、变换与绑定标识。 */
  it('只替换点位身份并保留历史取数说明、变换和绑定 id', () => {
    const current = binding('current')
    const history = binding('curve', {
      sourceKind: 'archive',
      nodeKey: null,
      detailJson: {
        nodeKey: EXISTING,
        range: { lastWindow: '7d' },
        interval: '1h',
        aggregate: 'max',
        timezone: 'Asia/Shanghai',
      },
    })
    const staticTitle = binding('title', {
      sourceKind: 'static',
      staticValueJson: '温度',
    })
    const original = node({ bindings: [current, history, staticTitle] })
    const sibling = node({ id: 'sibling', parentId: NODE_ID })
    const screen = dashboard([original, sibling])
    const result = plan(screen, [
      row('current'),
      row('curve', { rowNumber: 3 }),
    ])
    expect(result).toMatchObject({ errorCount: 0, changeCount: 2 })
    expect(
      result.rows.every((entry) => entry.after.includes('00123#Temp')),
    ).toBe(true)
    expect(result.nodes[0]).toEqual({
      ...original,
      bindings: [
        { ...current, nodeKey: POINT.nodeKey },
        {
          ...history,
          detailJson: { ...history.detailJson, nodeKey: POINT.nodeKey },
        },
        staticTitle,
      ],
    })
    expect(result.nodes[0]?.configJson).toBe(original.configJson)
    expect(result.nodes[1]).toBe(sibling)
    expect(original.bindings[0]?.nodeKey).toBe(EXISTING)
  })

  /** 验证新建实时与归档绑定且归档默认采用一小时窗口。 */
  it('新建实时和归档绑定，缺省使用一小时历史窗', () => {
    const screen = dashboard([node()])
    const result = plan(screen, [
      row('current'),
      row('curve', { rowNumber: 3 }),
    ])
    expect(result.nodes[0]?.bindings).toMatchObject([
      { fieldKey: 'current', sourceKind: 'opcua', nodeKey: POINT.nodeKey },
      {
        fieldKey: 'curve',
        sourceKind: 'archive',
        nodeKey: null,
        detailJson: { nodeKey: POINT.nodeKey, range: { lastWindow: '1h' } },
      },
    ])
    expect(result.nodes[0]?.bindings[0]?.id).not.toBe(
      result.nodes[0]?.bindings[1]?.id,
    )
  })

  /** 验证大屏、版本、实体或点位无效时拒绝更新。 */
  it('拒绝错误大屏、旧版本、实体变化、未知或占用的槽及非精确点位', () => {
    const screen = dashboard([
      node({
        bindings: [
          binding('title', { sourceKind: 'static', staticValueJson: '温度' }),
        ],
      }),
    ])
    for (const invalid of [
      row('current', { dashboardId: 'other' }),
      row('current', { dashboardVersion: 4 }),
      row('current', { entityId: 'old-entity' }),
      row('doesNotExist'),
      row('title'),
      row('current', { targetPointCode: '00123#temp' }),
      row('current', { targetPointCode: '' }),
    ]) {
      const result = plan(screen, [invalid, row('target', { rowNumber: 3 })])
      expect(result.errorCount).toBe(1)
      expect(result.nodes).toBe(screen.nodes)
    }
  })

  /** 验证重复行以及未归档或文本历史点位被拒绝。 */
  it('拒绝重复行、未归档或文本历史点位', () => {
    const screen = dashboard([node()])
    const duplicate = plan(screen, [
      row('current'),
      row('current', { rowNumber: 3 }),
    ])
    expect(duplicate.errorCount).toBe(2)
    expect(duplicate.nodes).toBe(screen.nodes)
    expect(
      plan(screen, [row('curve')], [{ ...POINT, archiveEnabled: false }])
        .rows[0]?.message,
    ).toContain('未启用归档')
    expect(
      plan(screen, [row('curve')], [{ ...POINT, dataType: 'string' }]).rows[0]
        ?.message,
    ).toContain('文本点位')
  })

  /** 验证空行被忽略且绑定未变化时不产生写入。 */
  it('忽略未填写的行，已绑定同一点位不制造写入', () => {
    const screen = dashboard([
      node({ bindings: [binding('current', { nodeKey: POINT.nodeKey })] }),
    ])
    const result = plan(screen, [
      row('current'),
      row('curve', { targetSourceCode: '', targetPointCode: '', rowNumber: 3 }),
    ])
    expect(result.rows.map(({ status }) => status)).toEqual(['unchanged'])
    expect(result.rows[0]?.message).toBe('无需更改')
    expect(result.changeCount).toBe(0)
    expect(result.nodes).toBe(screen.nodes)
  })

  /** 验证允许应用的类型差异会返回核对提示。 */
  it('对允许应用的类型差异给出提示', () => {
    const result = plan(
      dashboard([node()]),
      [row('current')],
      [{ ...POINT, dataType: 'string' }],
    )
    expect(result.rows[0]).toMatchObject({
      status: 'change',
      message: expect.stringContaining('请核对'),
    })
  })
})

/** 离线台账列绑定导入与校验行为。 */
describe('离线台账列绑定', () => {
  /** 验证归档停用点位报错时会拦截同批台账列回填。 */
  it('再次指定已停用归档的当前点位时，仍拦截同批台账回填', () => {
    const screen = dashboard([
      node({
        bindings: [
          binding('curve', {
            sourceKind: 'archive',
            nodeKey: null,
            detailJson: {
              nodeKey: POINT.nodeKey,
              range: { lastWindow: '30m' },
            },
          }),
        ],
      }),
    ])
    const result = plan(
      screen,
      [row('curve'), datasetRow('target', { rowNumber: 3 })],
      [{ ...POINT, archiveEnabled: false }],
    )
    expect(result.rows[0]).toMatchObject({
      status: 'error',
      message: expect.stringContaining('未启用归档'),
    })
    expect(result.errorCount).toBe(1)
    expect(result.nodes).toBe(screen.nodes)
  })

  /** 验证单批导入同时支持实时点位、历史点位与台账计算列。 */
  it('一次导入实时点位、历史点位与最新的台账计算列', () => {
    const original = node()
    const screen = dashboard([original])
    const result = plan(screen, [
      row('current'),
      row('curve', { rowNumber: 3 }),
      datasetRow('target', { rowNumber: 4 }),
    ])
    expect(result).toMatchObject({ errorCount: 0, changeCount: 3 })
    expect(result.rows[2]?.after).toContain('pv-01 / 今日发电量')
    expect(result.nodes[0]?.bindings).toMatchObject([
      { fieldKey: 'current', sourceKind: 'opcua', nodeKey: POINT.nodeKey },
      { fieldKey: 'curve', sourceKind: 'archive' },
      {
        fieldKey: 'target',
        sourceKind: 'dataset',
        nodeKey: null,
        detailJson: { datasetKey: COLUMN.datasetKey, range: {} },
      },
    ])
    expect(result.nodes[0]?.configJson).toBe(original.configJson)
    expect(original.bindings).toEqual([])
  })

  /** 验证不同来源类型的台账列均可导入绑定。 */
  it.each<OfflineDatasetColumn['source']>(['manual', 'point', 'formula'])(
    '允许 %s 来源的台账列',
    (source) => {
      const result = plan(
        dashboard([node()]),
        [datasetRow('target')],
        [],
        [{ ...COLUMN, source }],
      )
      expect(result.changeCount).toBe(1)
    },
  )

  /** 验证标量绑定切换来源时保留标识与变换并清除旧取数字段。 */
  it('切换标量绑定的来源时保留绑定身份及变换，清除上一种取数身份', () => {
    const realtime = binding('current')
    const dataset = binding('target', {
      sourceKind: 'dataset',
      nodeKey: null,
      detailJson: {
        datasetKey: COLUMN.datasetKey,
        range: { lastWindow: 'today' },
      },
    })
    const screen = dashboard([node({ bindings: [realtime, dataset] })])
    const result = plan(screen, [
      datasetRow('current'),
      row('target', { rowNumber: 3 }),
    ])
    expect(result.nodes[0]?.bindings).toEqual([
      {
        ...realtime,
        sourceKind: 'dataset',
        nodeKey: null,
        detailJson: { datasetKey: COLUMN.datasetKey, range: {} },
      },
      {
        ...dataset,
        sourceKind: 'opcua',
        nodeKey: POINT.nodeKey,
        detailJson: null,
      },
    ])
  })

  /** 验证更换台账列保留时间参数且同列重复指定不产生变更。 */
  it('换台账列保留时间窗与时区，相同列不产生写入', () => {
    const alternate = {
      ...COLUMN,
      columnKey: '每日发电量',
      datasetKey: 'ds:pv-01:每日发电量',
    }
    const current = binding('target', {
      sourceKind: 'dataset',
      nodeKey: null,
      detailJson: {
        datasetKey: alternate.datasetKey,
        range: { lastWindow: 'today' },
        timezone: 'Asia/Shanghai',
      },
    })
    const screen = dashboard([node({ bindings: [current] })])
    const unchanged = plan(
      screen,
      [datasetRow('target', { targetColumnKey: alternate.columnKey })],
      [],
      [alternate],
    )
    expect(unchanged.rows[0]).toMatchObject({ status: 'unchanged' })
    expect(unchanged.nodes).toBe(screen.nodes)
    const changed = plan(
      screen,
      [datasetRow('target')],
      [],
      [COLUMN, alternate],
    )
    expect(changed.rows[0]?.before).toContain(alternate.columnKey)
    expect(changed.nodes[0]?.bindings[0]).toEqual({
      ...current,
      detailJson: { ...current.detailJson, datasetKey: COLUMN.datasetKey },
    })
  })

  /** 验证来源冲突、台账列缺失或时序槽选用最新台账值时拒绝整批。 */
  it('同一行填两种来源、台账列缺失或时序槽选最新台账值时拒绝整批', () => {
    const screen = dashboard([node()])
    for (const [invalid, message] of [
      [
        datasetRow('target', { targetSourceCode: POINT.sourceCode }),
        '只能选择',
      ],
      [datasetRow('target', { targetColumnKey: '' }), '同时填写'],
      [datasetRow('target', { targetDatasetCode: 'PV-01' }), '找不到'],
      [datasetRow('target', { targetColumnKey: '每日发电量' }), '找不到'],
      [datasetRow('curve'), '历史序列槽'],
    ] as const) {
      const result = plan(screen, [invalid, row('current', { rowNumber: 3 })])
      expect(result.rows[0]?.message).toContain(message)
      expect(result.errorCount).toBe(1)
      expect(result.nodes).toBe(screen.nodes)
    }
  })
})
