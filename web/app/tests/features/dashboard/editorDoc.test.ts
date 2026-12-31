/**
 * @fileoverview 验证编辑器文档的不可变操作、节点标识稳定性、排序口径与整树替换入参契约。
 */
import { describe, expect, it } from 'vitest'
import { getModule, registerBuiltinModules } from '@dt/modules'
import type {
  BindingPayload,
  ConfigField,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'

import {
  boundPointKeys,
  createBinding,
  createNode,
  mergeConfigBatch,
  nextZIndex,
  removeBinding,
  removeSubtree,
  setBindings,
  setConfig,
  setConfigValue,
  setConfigValueBatch,
  setGeometry,
  setVisible,
  setVisibleBatch,
  siblingCount,
  sortNodes,
  subtreeIds,
  toLayoutInput,
  upsertBinding,
} from '@/features/dashboard/editorDoc'

// 测试用演示模块清单
const MANIFEST: ModuleManifest = {
  type: 'demo-card',
  displayName: '演示卡片',
  category: '演示',
  defaultSize: { width: 320, height: 180 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用大屏节点。
 * @param over 需要覆盖的节点属性
 */
function node(over: Partial<DashboardNodePayload> = {}): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo-card',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '2026-08-14T00:00:00Z',
    updatedAt: '2026-08-14T00:00:00Z',
    bindings: [],
    ...over,
  }
}

/**
 * 构造测试用数据绑定。
 * @param over 需要覆盖的绑定属性
 */
function binding(over: Partial<BindingPayload> = {}): BindingPayload {
  return {
    id: 'b1',
    nodeId: 'n1',
    fieldKey: 'value',
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '2026-08-14T00:00:00Z',
    updatedAt: '2026-08-14T00:00:00Z',
    ...over,
  }
}

/** 验证新建节点的初始属性、默认配置克隆、落点错开与标识唯一性。 */
describe('新建节点', () => {
  /** 验证新建布局与装饰节点带入创建默认配置且不影响已有节点。 */
  it('新建布局与装饰节点带入创建配置，同屏旧节点按原配置保存', () => {
    registerBuiltinModules()
    const frameless = { borderStyle: 'none' }
    const defaults = {
      'text-block': { __cardStyle: frameless, padding: 0 },
      clock: { __cardStyle: frameless },
      'image-block': { __cardStyle: frameless },
      footer: { __cardStyle: frameless, sweepOpacity: 0 },
      container: { showTitle: false, showDotGrid: false },
    }
    for (const [moduleType, expected] of Object.entries(defaults)) {
      const manifest = getModule(moduleType)
      if (!manifest) throw new Error(moduleType)
      const existing = node({ moduleType })
      const added = createNode({
        dashboardId: existing.dashboardId,
        manifest,
        parentId: null,
        siblingCount: 1,
        zIndex: 1,
      })
      const saved = toLayoutInput([existing, added])
      expect(saved.map((row) => row.config_json)).toEqual([{}, expected])
    }
  })

  /** 验证新建节点采用清单缺省尺寸、可见且无绑定。 */
  it('取清单的缺省尺寸，初始可见，没有绑定', () => {
    const created = createNode({
      dashboardId: 'd1',
      manifest: MANIFEST,
      parentId: null,
      siblingCount: 0,
      zIndex: 3,
    })

    expect(created.w).toBe(320)
    expect(created.h).toBe(180)
    expect(created.zIndex).toBe(3)
    expect(created.isVisible).toBe(true)
    expect(created.bindings).toEqual([])
    expect(created.moduleType).toBe('demo-card')
  })

  /** 验证新建节点深克隆出厂配置且不与清单或其他节点共享引用。 */
  it('清单的出厂配置深克隆落库，两个新节点互不共享同一只袋子', () => {
    const manifest = {
      ...MANIFEST,
      defaultConfig: { __cardStyle: { corners: false } },
    }
    const input = {
      dashboardId: 'd1',
      manifest,
      parentId: null,
      siblingCount: 0,
      zIndex: 0,
    }

    const first = createNode(input)
    const second = createNode(input)

    expect(first.configJson).toEqual({ __cardStyle: { corners: false } })
    expect(first.configJson.__cardStyle).not.toBe(second.configJson.__cardStyle)
    expect(first.configJson.__cardStyle).not.toBe(
      manifest.defaultConfig.__cardStyle,
    )
  })

  /** 验证未定义出厂配置时初始化为空对象。 */
  it('清单没给出厂配置时是空袋子', () => {
    const created = createNode({
      dashboardId: 'd1',
      manifest: MANIFEST,
      parentId: null,
      siblingCount: 0,
      zIndex: 0,
    })

    expect(created.configJson).toEqual({})
  })

  /** 验证新建节点不生成 clientKey。 */
  it('不给 client_key——id 已经唯一，再造一个本地键只是多一处会撞的东西', () => {
    const created = createNode({
      dashboardId: 'd1',
      manifest: MANIFEST,
      parentId: null,
      siblingCount: 0,
      zIndex: 0,
    })

    expect(created.clientKey).toBeNull()
  })

  /** 验证连续新增二十个节点时初始落点互不相同。 */
  it('连着加到二十个，落点两两不同', () => {
    const spots = Array.from({ length: 20 }, (_, count) => {
      const created = createNode({
        dashboardId: 'd1',
        manifest: MANIFEST,
        parentId: null,
        siblingCount: count,
        zIndex: count,
      })
      return `${String(created.x)},${String(created.y)}`
    })

    expect(new Set(spots).size).toBe(20)
  })

  /** 验证大量新增节点时横向落点仍保持在设计稿左半区。 */
  it('节点再多，新落点也不越过设计稿左半边', () => {
    const xs = Array.from(
      { length: 200 },
      (_, count) =>
        createNode({
          dashboardId: 'd1',
          manifest: MANIFEST,
          parentId: null,
          siblingCount: count,
          zIndex: count,
        }).x,
    )

    expect(Math.max(...xs)).toBeLessThan(1000)
  })

  /** 验证同层已有节点时新节点落点自动错开。 */
  it('同层已有节点时错开落点，不与已有节点完全重叠', () => {
    const first = createNode({
      dashboardId: 'd1',
      manifest: MANIFEST,
      parentId: null,
      siblingCount: 0,
      zIndex: 0,
    })
    const second = createNode({
      dashboardId: 'd1',
      manifest: MANIFEST,
      parentId: null,
      siblingCount: 1,
      zIndex: 1,
    })

    expect(second.x).toBeGreaterThan(first.x)
    expect(second.y).toBeGreaterThan(first.y)
  })

  /** 验证两次新建节点生成的标识互不相同。 */
  it('两次新建给出不同的 id', () => {
    const left = createNode({
      dashboardId: 'd1',
      manifest: MANIFEST,
      parentId: null,
      siblingCount: 0,
      zIndex: 0,
    })
    const right = createNode({
      dashboardId: 'd1',
      manifest: MANIFEST,
      parentId: null,
      siblingCount: 0,
      zIndex: 0,
    })

    expect(left.id).not.toBe(right.id)
  })
})

/** 验证同层堆叠序计算与兄弟节点计数。 */
describe('同层计数', () => {
  /** 验证 nextZIndex 返回同层最大堆叠序加一且空层返回 0。 */
  it('nextZIndex 取同层最大 z 加一，空层给 0', () => {
    const nodes = [node({ id: 'a', zIndex: 2 }), node({ id: 'b', zIndex: 5 })]

    expect(nextZIndex(nodes, null)).toBe(6)
    expect(nextZIndex(nodes, 'a')).toBe(0)
  })

  /** 验证 siblingCount 仅统计同一父节点下的节点数量。 */
  it('siblingCount 只数同一个父下的节点', () => {
    const nodes = [
      node({ id: 'a' }),
      node({ id: 'b' }),
      node({ id: 'c', parentId: 'a' }),
    ]

    expect(siblingCount(nodes, null)).toBe(2)
    expect(siblingCount(nodes, 'a')).toBe(1)
  })
})

/** 验证子树删除与子树标识收集的不可变行为。 */
describe('删除子树', () => {
  /** 验证删除节点时级联移除全部后代节点。 */
  it('连孙节点一起删', () => {
    const nodes = [
      node({ id: 'a' }),
      node({ id: 'b', parentId: 'a' }),
      node({ id: 'c', parentId: 'b' }),
      node({ id: 'd' }),
    ]

    expect(removeSubtree(nodes, 'a').map((item) => item.id)).toEqual(['d'])
  })

  /** 验证 subtreeIds 结果包含目标节点自身。 */
  it('subtreeIds 含自己', () => {
    const nodes = [node({ id: 'a' }), node({ id: 'b', parentId: 'a' })]

    expect([...subtreeIds(nodes, 'a')].sort()).toEqual(['a', 'b'])
  })

  /** 验证删除子树不修改原节点数组。 */
  it('不改原数组', () => {
    const nodes = [node({ id: 'a' }), node({ id: 'b', parentId: 'a' })]
    removeSubtree(nodes, 'a')

    expect(nodes).toHaveLength(2)
  })
})

/** 验证单节点几何、显隐与配置修改的不可变引用行为。 */
describe('改节点', () => {
  /** 验证几何与显隐更新仅替换目标节点引用。 */
  it('几何、显隐、z 序各自只换那一个节点的引用', () => {
    const nodes = [node({ id: 'a' }), node({ id: 'b' })]
    const moved = setGeometry(nodes, 'a', { x: 10, y: 20, w: 30, h: 40 })

    expect(moved[0]).not.toBe(nodes[0])
    expect(moved[1]).toBe(nodes[1])
    expect(moved[0]?.x).toBe(10)
    expect(setVisible(nodes, 'a', false)[0]?.isVisible).toBe(false)
  })

  /** 验证按路径写入配置时不修改原配置对象。 */
  it('按路径写配置，深层键逐层复制而不是就地改', () => {
    const nodes = [node({ id: 'a', configJson: { box: { pad: 4 } } })]
    const changed = setConfigValue(nodes, 'a', ['box', 'pad'], 12)

    expect(changed[0]?.configJson).toEqual({ box: { pad: 12 } })
    expect(nodes[0]?.configJson).toEqual({ box: { pad: 4 } })
  })

  /** 验证整块替换节点配置对象。 */
  it('整块替换配置', () => {
    const nodes = [node({ id: 'a', configJson: { title: '旧' } })]

    expect(setConfig(nodes, 'a', { title: '新' })[0]?.configJson).toEqual({
      title: '新',
    })
  })
})

/** 验证批量路径写入与浅合并配置的语义。 */
describe('批量改配置', () => {
  /** 验证清空叶子键仅移除目标覆盖并保留其他配置。 */
  it('清空叶子键只删除该覆盖，保留各自的其它设置', () => {
    const nodes = [
      node({ id: 'a', configJson: { style: { size: 14, color: 'red' } } }),
      node({ id: 'b', configJson: { style: { size: 16, color: 'blue' } } }),
    ]
    const next = setConfigValueBatch(
      nodes,
      ['a', 'b'],
      ['style', 'size'],
      undefined,
    )
    expect(next.map((n) => n.configJson)).toStrictEqual([
      { style: { color: 'red' } },
      { style: { color: 'blue' } },
    ])
    expect(nodes[0]?.configJson).toStrictEqual({
      style: { size: 14, color: 'red' },
    })
  })

  /** 验证清空继承复合字段的单个子键时保留其余继承属性。 */
  it('清空继承的字体字号时仍继承同一对象中的颜色', () => {
    const fields: ConfigField[] = [
      {
        key: 'font',
        type: 'font',
        label: '字体',
        default: { size: 16, color: 'blue' },
      },
    ]
    const nodes = [node({ id: 'a' })]
    const changed = setConfigValueBatch(
      nodes,
      ['a'],
      ['font', 'size'],
      undefined,
      fields,
    )
    expect(changed[0]?.configJson).toStrictEqual({ font: { color: 'blue' } })
  })

  /** 验证首次修改嵌套字段时保留同级默认配置。 */
  it('第一次修改嵌套字段时保留已继承的同级配置', () => {
    const schema: ConfigField[] = [
      {
        key: 'chart',
        label: '图',
        type: 'object',
        default: { color: 'blue' },
        fields: [
          {
            key: 'legend',
            label: '图例',
            type: 'object',
            default: { label: '读数', align: 'left' },
            fields: [{ key: 'label', label: '名称', type: 'string' }],
          },
        ],
      },
    ]
    const nodes = [
      node({ id: 'a' }),
      node({
        id: 'b',
        configJson: { chart: { color: 'red', legend: { align: 'right' } } },
      }),
    ]
    const next = setConfigValueBatch(
      nodes,
      ['a', 'b'],
      ['chart', 'legend', 'label'],
      '新名称',
      schema,
    )
    expect(next.map((n) => n.configJson)).toStrictEqual([
      { chart: { color: 'blue', legend: { label: '新名称', align: 'left' } } },
      { chart: { color: 'red', legend: { label: '新名称', align: 'right' } } },
    ])
  })

  /** 验证批量写入仅修改目标节点且不影响未选中节点。 */
  it('同一条路径的同一个值写到全部目标节点，目标之外不动', () => {
    const nodes = [
      node({ id: 'a', configJson: { title: '甲' } }),
      node({ id: 'b', configJson: { title: '乙' } }),
      node({ id: 'c', configJson: { title: '丙' } }),
    ]

    const changed = setConfigValueBatch(nodes, ['a', 'b'], ['title'], '新')

    expect(changed[0]?.configJson).toEqual({ title: '新' })
    expect(changed[1]?.configJson).toEqual({ title: '新' })
    expect(changed[2]).toBe(nodes[2])
  })

  /** 验证写入等值时保留目标节点原引用。 */
  it('值已经相等（Object.is）的节点原样返回引用，全体等值时整表不变', () => {
    const nodes = [
      node({ id: 'a', configJson: { title: '同' } }),
      node({ id: 'b', configJson: { title: '同' } }),
    ]

    const unchanged = setConfigValueBatch(nodes, ['a', 'b'], ['title'], '同')

    expect(unchanged[0]).toBe(nodes[0])
    expect(unchanged[1]).toBe(nodes[1])
  })

  /** 验证批量写入引用类型值时整块替换字段。 */
  it('数组/对象字段批量写是整块替换：各节点共享同一个引用（现状钉住）', () => {
    const nodes = [node({ id: 'a' }), node({ id: 'b' })]
    const rows = [{ label: '一' }]

    const changed = setConfigValueBatch(nodes, ['a', 'b'], ['rows'], rows)

    expect(changed[0]?.configJson.rows).toBe(rows)
    expect(changed[0]?.configJson.rows).toBe(changed[1]?.configJson.rows)
  })

  /** 验证批量浅合并保留各节点既有未覆盖配置键。 */
  it('浅合并批量：各节点在自己的 configJson 上合并，预设没提到的键原样保留', () => {
    const nodes = [
      node({ id: 'a', configJson: { title: '甲', pad: 4 } }),
      node({ id: 'b', configJson: { title: '乙' } }),
      node({ id: 'c', configJson: {} }),
    ]

    const merged = mergeConfigBatch(nodes, ['a', 'b'], { accent: '#fff' })

    expect(merged[0]?.configJson).toEqual({
      title: '甲',
      pad: 4,
      accent: '#fff',
    })
    expect(merged[1]?.configJson).toEqual({ title: '乙', accent: '#fff' })
    expect(merged[2]).toBe(nodes[2])
  })

  /** 验证批量浅合并覆盖同名旧值。 */
  it('浅合并盖掉同名旧值', () => {
    const nodes = [node({ id: 'a', configJson: { accent: '#000' } })]

    expect(
      mergeConfigBatch(nodes, ['a'], { accent: '#fff' })[0]?.configJson,
    ).toEqual({ accent: '#fff' })
  })
})

/** 验证批量显隐更新与引用稳定性。 */
describe('批量改显隐', () => {
  /** 验证批量显隐仅更新目标节点。 */
  it('目标集合一次写到位，目标之外不动', () => {
    const nodes = [
      node({ id: 'a', isVisible: true }),
      node({ id: 'b', isVisible: false }),
      node({ id: 'c', isVisible: true }),
    ]

    const hidden = setVisibleBatch(nodes, ['a', 'b'], false)

    expect(hidden[0]?.isVisible).toBe(false)
    expect(hidden[1]?.isVisible).toBe(false)
    expect(hidden[2]).toBe(nodes[2])
  })

  /** 验证已是目标显隐状态的节点保持原引用。 */
  it('已是目标值的节点原样返回引用——全体已达标时整表逐项同引用，不该置脏', () => {
    const nodes = [
      node({ id: 'a', isVisible: false }),
      node({ id: 'b', isVisible: false }),
    ]

    const unchanged = setVisibleBatch(nodes, ['a', 'b'], false)

    expect(unchanged[0]).toBe(nodes[0])
    expect(unchanged[1]).toBe(nodes[1])
  })
})

/** 验证节点几何参数的取整、边界钳制与非法值处理。 */
describe('几何的取值域', () => {
  /** 验证几何坐标与尺寸均按整数取整。 */
  it('四项都取整——服务端是整数字段，小数会让整树替换整批被拒', () => {
    const nodes = [node({ id: 'a' })]
    const moved = setGeometry(nodes, 'a', {
      x: 10.4,
      y: 20.6,
      w: 30.5,
      h: 40.49,
    })

    expect(moved[0]?.x).toBe(10)
    expect(moved[0]?.y).toBe(21)
    expect(moved[0]?.w).toBe(31)
    expect(moved[0]?.h).toBe(40)
  })

  /** 验证节点宽高下限被钳制为 1。 */
  it('宽高夹到至少 1，不许拖成 0', () => {
    const nodes = [node({ id: 'a' })]
    const shrunk = setGeometry(nodes, 'a', { x: 0, y: 0, w: 0, h: -5 })

    expect(shrunk[0]?.w).toBe(1)
    expect(shrunk[0]?.h).toBe(1)
  })

  /** 验证坐标与尺寸被钳制在规定数值范围内。 */
  it('坐标夹在 ±100000 之内，与服务端同一套取值域', () => {
    const nodes = [node({ id: 'a' })]
    const far = setGeometry(nodes, 'a', {
      x: 1e9,
      y: -1e9,
      w: 1e9,
      h: 100,
    })

    expect(far[0]?.x).toBe(100000)
    expect(far[0]?.y).toBe(-100000)
    expect(far[0]?.w).toBe(100000)
  })

  /** 验证取整后与原几何一致时保持原节点引用。 */
  it('取整之后与原值一样时原样返回那个节点，一次单击不算一次改动', () => {
    const nodes = [node({ id: 'a', x: 10, y: 20, w: 30, h: 40 })]
    const same = setGeometry(nodes, 'a', { x: 10, y: 20, w: 30, h: 40 })
    const rounded = setGeometry(nodes, 'a', {
      x: 10.2,
      y: 19.8,
      w: 30,
      h: 40,
    })

    expect(same[0]).toBe(nodes[0])
    expect(rounded[0]).toBe(nodes[0])
  })

  /** 验证非有限数值按 0 归一化后再执行范围钳制。 */
  it('非有限数按 0 再夹，不许把 NaN 写进节点', () => {
    const nodes = [node({ id: 'a' })]
    const broken = setGeometry(nodes, 'a', {
      x: Number.NaN,
      y: 0,
      w: Number.POSITIVE_INFINITY,
      h: 40,
    })

    expect(broken[0]?.x).toBe(0)
    expect(broken[0]?.w).toBe(1)
  })

  /** 验证整树替换入参中的几何字段全为整数。 */
  it('整树替换的入参里几何全是整数', () => {
    const nodes = setGeometry([node({ id: 'a' })], 'a', {
      x: 1.5,
      y: 2.5,
      w: 3.5,
      h: 4.5,
    })
    const [input] = toLayoutInput(nodes)

    for (const value of [input?.x, input?.y, input?.w, input?.h]) {
      expect(Number.isInteger(value)).toBe(true)
    }
  })
})

/** 验证节点数据绑定的创建、更新、排序与移除行为。 */
describe('绑定', () => {
  /** 验证覆盖同一绑定槽位时保留既有绑定标识。 */
  it('同一个槽再写一次沿用旧 id——重生成会让实时推送的关联键每次保存断一次', () => {
    const existing = binding({ id: 'keep-me', fieldKey: 'value' })
    const nodes = [node({ id: 'a', bindings: [existing] })]
    const replaced = upsertBinding(
      nodes,
      'a',
      binding({ id: 'brand-new', fieldKey: 'value', sourceKind: 'opcua' }),
    )

    expect(replaced[0]?.bindings[0]?.id).toBe('keep-me')
    expect(replaced[0]?.bindings[0]?.sourceKind).toBe('opcua')
  })

  /** 验证新增绑定槽位并按字段键与标识排序。 */
  it('新槽追加，并按 (fieldKey, id) 定序', () => {
    const nodes = [node({ id: 'a', bindings: [binding({ fieldKey: 'zeta' })] })]
    const added = upsertBinding(
      nodes,
      'a',
      binding({ id: 'b2', fieldKey: 'alpha' }),
    )

    expect(added[0]?.bindings.map((item) => item.fieldKey)).toEqual([
      'alpha',
      'zeta',
    ])
  })

  /** 验证删除绑定仅移除目标字段槽位。 */
  it('删一条只删那个槽', () => {
    const nodes = [
      node({
        id: 'a',
        bindings: [
          binding({ id: 'b1', fieldKey: 'one' }),
          binding({ id: 'b2', fieldKey: 'two' }),
        ],
      }),
    ]

    expect(
      removeBinding(nodes, 'a', 'one')[0]?.bindings.map((item) => item.id),
    ).toEqual(['b2'])
  })

  /** 验证批量替换绑定后仍按稳定顺序排列。 */
  it('整批换绑定后仍按 (fieldKey, id) 定序', () => {
    const nodes = [node({ id: 'a' })]
    const replaced = setBindings(nodes, 'a', [
      binding({ id: 'b2', fieldKey: 'two' }),
      binding({ id: 'b1', fieldKey: 'one' }),
    ])

    expect(replaced[0]?.bindings.map((item) => item.fieldKey)).toEqual([
      'one',
      'two',
    ])
  })

  /** 验证 createBinding 默认创建未赋值的常量绑定。 */
  it('createBinding 默认是常量来源，取值还没配', () => {
    const created = createBinding('a', 'value')

    expect(created.sourceKind).toBe('static')
    expect(created.nodeKey).toBeNull()
    expect(created.staticValueJson).toBeNull()
  })
})

/** 验证节点排序口径与整树替换入参转换规则。 */
describe('顺序与整树替换入参', () => {
  /** 验证节点按 parentId、zIndex、id 排序且顶层优先。 */
  it('节点序是 (parentId, zIndex, id)，顶层排在有父节点的前面', () => {
    const nodes = [
      node({ id: 'z', parentId: 'p', zIndex: 0 }),
      node({ id: 'b', zIndex: 5 }),
      node({ id: 'a', zIndex: 5 }),
      node({ id: 'c', zIndex: 1 }),
    ]

    expect(sortNodes(nodes).map((item) => item.id)).toEqual([
      'c',
      'a',
      'b',
      'z',
    ])
  })

  /** 验证整树替换入参保留标识并与 sortNodes 顺序一致。 */
  it('整树替换入参逐条带上 id，且顺序与 sortNodes 一致', () => {
    const nodes = [node({ id: 'b', zIndex: 2 }), node({ id: 'a', zIndex: 1 })]

    expect(toLayoutInput(nodes).map((item) => item.id)).toEqual(['a', 'b'])
  })

  /** 验证历史绑定详情字段转换为下划线命名。 */
  it('历史绑定的取数说明写成 snake_case，服务端才校验得到它的 node_key', () => {
    const nodes = [
      node({
        id: 'a',
        bindings: [
          binding({
            fieldKey: 'series',
            sourceKind: 'archive',
            detailJson: { nodeKey: 'src-1:temp', range: { lastWindow: '1h' } },
          }),
        ],
      }),
    ]

    expect(toLayoutInput(nodes)[0]?.bindings[0]?.detail_json).toEqual({
      node_key: 'src-1:temp',
      range: { last_window: '1h' },
    })
  })

  /** 验证非历史来源绑定的详情字段输出为空。 */
  it('非历史来源的取数说明是 null', () => {
    const nodes = [node({ id: 'a', bindings: [binding({ fieldKey: 'v' })] })]

    expect(toLayoutInput(nodes)[0]?.bindings[0]?.detail_json).toBeNull()
  })
})

/** 验证本屏实时绑定点位键提取规则。 */
describe('本屏用到的点位', () => {
  /** 验证仅收集已选点位的实时绑定键并去重升序返回。 */
  it('只收实时绑定且已挑点的那些，去重后升序', () => {
    const nodes = [
      node({
        id: 'a',
        bindings: [
          binding({ fieldKey: 'one', sourceKind: 'opcua', nodeKey: 's:b' }),
          binding({ fieldKey: 'two', sourceKind: 'opcua', nodeKey: 's:a' }),
          binding({ fieldKey: 'three', sourceKind: 'opcua', nodeKey: null }),
          binding({ fieldKey: 'four', sourceKind: 'static' }),
        ],
      }),
      node({
        id: 'b',
        bindings: [
          binding({ fieldKey: 'one', sourceKind: 'opcua', nodeKey: 's:b' }),
        ],
      }),
    ]

    expect([...boundPointKeys(nodes)]).toEqual(['s:a', 's:b'])
  })
})
