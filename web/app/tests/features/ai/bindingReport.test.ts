/** @fileoverview 绑定报告生成契约测试，覆盖清单驱动与行表驱动的槽位、实体信息与分页行为。 */
import { describe, expect, it } from 'vitest'
import type { BindingPayload, ModuleManifest } from '@dt/contracts'

import {
  manifestBindingReport,
  manifestBindingRows,
  rowsBindingReport,
  slotsFromRows,
  type BindingRowInput,
} from '@/features/ai/bindingReport'
import { bindingReportQuery } from '@/features/ai/bindingReportQuery'

// 声明行名与行数的模块清单测试样例
const MANIFEST: ModuleManifest = {
  type: 'metric-demo',
  displayName: '实时数值卡',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [
    { key: 'title', label: '标题', dataType: 'string' },
    {
      key: 'itemValues',
      label: '读数',
      dataType: 'number',
      isArray: true,
      isEntityPinned: true,
      isRequired: true,
      arrayFields: [{ key: 'value', label: '读数', dataType: 'number' }],
    },
  ],
  bindingRowLabels: () => ({
    'itemValues[0].value': { title: '1 号机组温度', id: 'm-1' },
    'itemValues[1].value': { title: '2 号机组温度', id: 'm-2' },
  }),
  bindingRowCounts: () => ({ itemValues: 3 }),
  component: () => Promise.resolve({ default: {} }),
}

// 不声明行名与行数的模块清单测试样例
const LOOSE: ModuleManifest = {
  type: 'metric-demo',
  displayName: '实时数值卡',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: MANIFEST.bindings,
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造绑定载荷测试样例。
 * @param fieldKey 绑定字段键
 * @param nodeKey 点位键，为空表示静态绑定
 */
function binding(fieldKey: string, nodeKey: string | null): BindingPayload {
  return {
    id: `b-${fieldKey}`,
    nodeId: 'n1',
    fieldKey,
    sourceKind: nodeKey === null ? 'static' : 'opcua',
    nodeKey,
    staticValueJson: nodeKey === null ? 7 : null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '',
    updatedAt: '',
  }
}

/**
 * 按模块清单生成绑定报告。
 * @param bindings 已有绑定列表
 * @param manifest 模块清单样例
 */
function report(bindings: readonly BindingPayload[], manifest = MANIFEST) {
  return manifestBindingReport({
    nodeId: 'n1',
    moduleType: manifest.type,
    nodeLabel: '主变监视',
    manifest,
    config: {},
    bindings,
  })
}

/** 模块清单驱动的绑定报告测试。 */
describe('靠模块清单摊', () => {
  /** 验证行数遵循清单声明并保留未绑定空行。 */
  it('行数跟着清单声明走，没绑的行也在，node_key 为 null', () => {
    const found = report([binding('itemValues[0].value', 's1:p1')])
    const slot = found.slots[0]
    expect(slot?.row_count).toBe(3)
    expect(slot?.rows.map((row) => row.node_key)).toEqual(['s1:p1', null, null])
  })

  /** 验证每行包含对应实体名称与编号。 */
  it('每一行带着它喂的那个实体的名字与 id', () => {
    const slot = report([]).slots[0]
    expect(slot?.rows[0]).toMatchObject({
      index: 0,
      field_key: 'itemValues[0].value',
      entity: '1 号机组温度',
      entity_id: 'm-1',
    })
    expect(slot?.rows[1]?.entity).toBe('2 号机组温度')
  })

  /** 验证缺失行名时使用默认行号标签。 */
  it('清单没给行名的那一行退回「第 N 行」而不是空着', () => {
    expect(report([]).slots[0]?.rows[2]?.entity).toBe('第 3 行')
  })

  /** 验证标量槽输出在 scalars 字段并保留静态值。 */
  it('标量槽单列在 scalars 里，带着它接的常量', () => {
    const found = report([binding('title', null)])
    expect(found.scalars).toEqual([
      {
        key: 'title',
        label: '标题',
        source_kind: 'static',
        node_key: null,
        static_value: 7,
        detail: null,
      },
    ])
  })

  /** 验证数组、实体固定和必填标记照常透传。 */
  it('槽声明照抄清单：数组、钉实体、必绑三格都在', () => {
    expect(report([]).slots[0]).toMatchObject({
      key: 'itemValues',
      label: '读数',
      data_type: 'number',
      is_array: true,
      is_entity_pinned: true,
      is_required: true,
    })
  })

  /** 验证节点显示名写入 node_label。 */
  it('画布上那个名字进 node_label', () => {
    expect(report([]).node_label).toBe('主变监视')
  })

  /** 验证清单未声明行数时依据已有绑定推断行数。 */
  it('清单没声明行数时按已有绑定推，不会凭空长出行', () => {
    const found = report([binding('itemValues[1].value', 's1:p2')], LOOSE)
    expect(found.slots[0]?.row_count).toBe(2)
    expect(found.slots[0]?.rows).toHaveLength(2)
  })

  /** 验证显式声明 0 行时返回空行列表。 */
  it('声明了 0 行的槽就是 0 行——不许按真假判而退回按绑定推', () => {
    const empty: ModuleManifest = {
      ...MANIFEST,
      bindingRowCounts: () => ({ itemValues: 0 }),
    }
    const found = report([binding('itemValues[0].value', 's1:p1')], empty)
    expect(found.slots[0]?.row_count).toBe(0)
    expect(found.slots[0]?.rows).toEqual([])
  })

  /** 验证超出查询上限时截断并标记截断状态。 */
  it('超过上限时截断并说出来', () => {
    const found = manifestBindingReport({
      nodeId: 'n1',
      moduleType: MANIFEST.type,
      nodeLabel: '主变监视',
      manifest: MANIFEST,
      config: {},
      bindings: [],
      query: bindingReportQuery({ slot_key: 'itemValues', limit: 2 }),
    })
    expect(found.slots[0]?.rows).toHaveLength(2)
    expect(found.is_truncated).toBe(true)
  })

  /** 验证未知模块返回空绑定报告而不抛错。 */
  it('认不出模块时给一份空规格书而不是抛', () => {
    const found = manifestBindingReport({
      nodeId: 'n1',
      moduleType: 'unknown',
      nodeLabel: '不认识',
      manifest: undefined,
      config: {},
      bindings: [],
    })
    expect(found).toMatchObject({ slots: [], scalars: [], is_truncated: false })
  })

  /** 验证标量与数组槽共享分页窗口且续页不重复。 */
  it('标量和数组共用分页窗口，续页不会重复标量或重编号', () => {
    const input = {
      nodeId: 'n1',
      moduleType: MANIFEST.type,
      nodeLabel: '主变监视',
      manifest: MANIFEST,
      config: {},
      bindings: [binding('title', null)],
    }
    const first = manifestBindingReport({
      ...input,
      query: bindingReportQuery({ limit: 1 }),
    })
    expect(first).toMatchObject({ total: 4, returned: 1, next_offset: 1 })
    expect(first.scalars[0]).toMatchObject({ key: 'title', static_value: 7 })
    expect(first.slots[0]?.rows).toEqual([])
    const next = manifestBindingReport({
      ...input,
      query: bindingReportQuery({ limit: 1, offset: first.next_offset }),
    })
    expect(next.scalars).toEqual([])
    expect(next.slots[0]?.rows[0]?.field_key).toBe('itemValues[0].value')
  })

  /** 验证展平行表包含标量槽条目。 */
  it('行表里标量槽也占一条，fieldKey 就是槽键', () => {
    const rows = manifestBindingRows({
      manifest: MANIFEST,
      config: {},
      bindings: [],
    })
    expect(rows[0]).toMatchObject({
      slotKey: 'title',
      index: 0,
      fieldKey: 'title',
    })
  })
})

// 孪生行表测试样例
const TWIN_ROWS: BindingRowInput[] = [
  {
    slotKey: 'anchorValues',
    index: 0,
    fieldKey: 'anchorValues[0].value',
    label: '1 号机组',
    entityId: 'a-1',
  },
  {
    slotKey: 'anchorValues',
    index: 1,
    fieldKey: 'anchorValues[1].value',
    label: '2 号机组',
    entityId: 'a-2',
  },
  {
    slotKey: 'panelValues',
    index: 0,
    fieldKey: 'panelValues[0].value',
    label: 'A 板 · 温度',
    entityId: 'p-1',
  },
]

/** 行表驱动的绑定报告测试。 */
describe('靠现成行表摊', () => {
  /** 验证行表按出现顺序反推槽位并合并已有绑定。 */
  it('孪生的行表直接喂得进来，槽按行的出现次序反推', () => {
    const found = rowsBindingReport({
      nodeId: 'n9',
      moduleType: 'twin-view',
      nodeLabel: '三维孪生',
      rows: TWIN_ROWS,
      bindings: [binding('anchorValues[1].value', 's1:p9')],
      slotLabels: { anchorValues: '锚点读数' },
    })
    expect(found.slots.map((slot) => slot.key)).toEqual([
      'anchorValues',
      'panelValues',
    ])
    expect(found.slots[0]?.label).toBe('锚点读数')
    expect(found.slots[0]?.rows[1]?.node_key).toBe('s1:p9')
    expect(found.slots[0]?.rows[0]?.node_key).toBeNull()
  })

  /** 验证未提供槽名时回退使用槽键。 */
  it('没给槽名就用槽键，不编一个出来', () => {
    expect(slotsFromRows(TWIN_ROWS)[1]?.label).toBe('panelValues')
  })

  /** 验证反推槽位的数据类型为 null。 */
  it('行表反推的槽不知道数据类型，如实给 null', () => {
    expect(slotsFromRows(TWIN_ROWS)[0]?.dataType).toBeNull()
  })

  /** 验证反推槽位标记为数组且固定实体。 */
  it('行表反推的槽一律算钉在实体上：行表存在就是因为行钉着实体', () => {
    expect(slotsFromRows(TWIN_ROWS)[0]).toMatchObject({
      isArray: true,
      isEntityPinned: true,
      rowCount: 2,
    })
  })

  /** 验证多子槽展开行按实体行号去重计数。 */
  it('多子槽展开后的行表按实体行号去重计数', () => {
    const expanded: BindingRowInput[] = [
      {
        slotKey: 'edgeValues',
        index: 0,
        fieldKey: 'edgeValues[0].active',
        label: '连线1',
        entityId: 'e1',
      },
      {
        slotKey: 'edgeValues',
        index: 0,
        fieldKey: 'edgeValues[0].direction',
        label: '连线1',
        entityId: 'e1',
      },
      {
        slotKey: 'edgeValues',
        index: 0,
        fieldKey: 'edgeValues[0].value',
        label: '连线1',
        entityId: 'e1',
      },
    ]
    const slots = slotsFromRows(expanded, { edgeValues: '连线读数' })
    expect(slots).toEqual([
      expect.objectContaining({
        key: 'edgeValues',
        label: '连线读数',
        rowCount: 1,
      }),
    ])
  })
})
