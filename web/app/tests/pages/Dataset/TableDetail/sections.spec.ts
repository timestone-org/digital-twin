/**
 * @fileoverview 台账详情各分区组件、列来源子组件及对应路由的接口与权限契约测试。
 */
import { describe, expect, it } from 'vitest'

import ColumnList from '@/pages/Dataset/TableDetail/components/ColumnList.vue'
import ColumnsPanel from '@/pages/Dataset/TableDetail/components/ColumnsPanel.vue'
import ColumnSourceFormula from '@/pages/Dataset/TableDetail/components/ColumnSourceFormula.vue'
import ColumnSourceManual from '@/pages/Dataset/TableDetail/components/ColumnSourceManual.vue'
import ColumnSourcePoint from '@/pages/Dataset/TableDetail/components/ColumnSourcePoint.vue'
import RecordCell from '@/pages/Dataset/TableDetail/components/RecordCell.vue'
import RecordTable from '@/pages/Dataset/TableDetail/components/RecordTable.vue'
import RecordsPanel from '@/pages/Dataset/TableDetail/components/RecordsPanel.vue'
import TrendPanel from '@/pages/Dataset/TableDetail/components/TrendPanel.vue'
import { router } from '@/router'

/**
 * 读取组件对外暴露的 props 或 emits 名称列表。
 * @param component 待检查的组件定义
 * @param field 要读取的接口字段名
 */
function faceNames(component: unknown, field: 'props' | 'emits'): string[] {
  if (typeof component !== 'object' || component === null) return []
  const face: unknown = Reflect.get(component, field)
  if (Array.isArray(face)) {
    return face.filter((name): name is string => typeof name === 'string')
  }
  if (typeof face === 'object' && face !== null) return Object.keys(face)
  return []
}

/**
 * 获取组件声明的业务 prop 名称列表。
 * @param component 待检查的组件定义
 */
function propNames(component: unknown): string[] {
  return faceNames(component, 'props').filter(
    (name) => !name.endsWith('Modifiers'),
  )
}

/**
 * 获取组件声明的 emits 事件名称列表。
 * @param component 待检查的组件定义
 */
function emitNames(component: unknown): string[] {
  return faceNames(component, 'emits')
}

/** 验证列配置分区组件的输入属性与事件契约。 */
describe('列配置分区的对外面', () => {
  /** 验证列配置分区仅接收 table、columns 与 busy 三个属性。 */
  it('收 table / columns / busy —— 详情页喂的就是这三个', () => {
    expect(propNames(ColumnsPanel).sort()).toEqual(['busy', 'columns', 'table'])
  })

  /** 验证列配置分区仅通过事件上报变更操作。 */
  it('⚠ 分区只 emit 不自取数：状态只在详情页那一份（设计 §7.2）', () => {
    expect(emitNames(ColumnsPanel).sort()).toEqual(['edit', 'move', 'remove'])
  })

  /** 验证列列表组件与列配置分区的事件名称完全一致。 */
  it('表格与分区的事件逐字一致——分区只是把它们原样往上传', () => {
    expect(emitNames(ColumnList).sort()).toEqual(emitNames(ColumnsPanel).sort())
  })
})

/** 验证数据分区及相关表格和单元格组件的接口契约。 */
describe('数据分区的对外面', () => {
  /** 验证数据分区接收与列配置分区相同的三个属性。 */
  it('与列配置分区收同样的三个 prop —— 详情页的出口只喂这三个', () => {
    expect(propNames(RecordsPanel).sort()).toEqual(['busy', 'columns', 'table'])
  })

  /** 验证数据表组件接收外部列定义并暴露完整交互事件。 */
  it('数据表收的是分区传下来的列定义，不自己取列', () => {
    expect(propNames(RecordTable)).toContain('columns')
    expect(emitNames(RecordTable).sort()).toEqual([
      'edit',
      'remove',
      'retry',
      'revoke',
      'update:page',
      'update:size',
    ])
  })

  /** 验证单元格组件接收列、行与中位数并仅上报撤销事件。 */
  it('一格收列定义、行与本页样本中位数，撤销只上报不自己发请求', () => {
    expect(propNames(RecordCell).sort()).toEqual([
      'busy',
      'column',
      'median',
      'row',
    ])
    expect(emitNames(RecordCell)).toEqual(['revoke'])
  })
})

/** 验证趋势分区组件的只读接口契约。 */
describe('趋势分区的对外面', () => {
  /** 验证趋势分区接收与其余分区一致的三个属性。 */
  it('也收同样的三个 prop —— 详情页的出口对三个分区一视同仁', () => {
    expect(propNames(TrendPanel).sort()).toEqual(['busy', 'columns', 'table'])
  })

  /** 验证趋势分区不向外发出任何事件。 */
  it('一个 emit 都没有：这一面只看不改', () => {
    expect(emitNames(TrendPanel)).toEqual([])
  })
})

/** 验证三种列来源配置子组件的输入属性契约。 */
describe('三个来源子块的对外面', () => {
  /** 验证人工录入子组件接收数据类型、默认值与必填状态。 */
  it('人工录入收数据类型，双向绑默认值与必填', () => {
    expect(propNames(ColumnSourceManual).sort()).toEqual([
      'dataType',
      'defaultValue',
      'isRequired',
    ])
  })

  /** 验证点位汇总子组件接收聚合口径、点位标识及关联参数。 */
  it('点位汇总双向绑点位标识与聚合口径，另收错误文案与正在配的列标识', () => {
    expect(propNames(ColumnSourcePoint).sort()).toEqual([
      'agg',
      'columnKey',
      'nodeKey',
      'nodeKeyError',
    ])
  })

  /** 验证公式子组件接收公式文本、错误信息与试算上下文属性。 */
  it('公式双向绑一行文本，另收错误文案与编辑器要用的那三项', () => {
    expect(propNames(ColumnSourceFormula).sort()).toEqual([
      'columnKey',
      'formula',
      'formulaError',
      'tableId',
      'unit',
    ])
  })
})

/** 验证台账详情各分区子路由的注册、重定向与权限配置。 */
describe('分区确实挂在路由上', () => {
  const BASE = '/datasets/:tableId'

  /** 验证列配置分区注册了独立子路由。 */
  it('列配置有自己的地址，可收藏、可后退、刷新还停在这一页', () => {
    expect(router.getRoutes().map((route) => route.path)).toContain(
      `${BASE}/columns`,
    )
  })

  /** 验证数据分区注册了独立子路由。 */
  it('数据分区也有自己的地址：刷新还停在这一页，链接发得出去', () => {
    expect(router.getRoutes().map((route) => route.path)).toContain(
      `${BASE}/records`,
    )
  })

  /** 验证趋势分区注册了独立子路由。 */
  it('趋势分区同样是一条子路由，而不是页内状态', () => {
    expect(router.getRoutes().map((route) => route.path)).toContain(
      `${BASE}/trend`,
    )
  })

  /** 验证趋势分区路由仅要求读取权限。 */
  it('⚠ 趋势分区也只挂读码：写码挂路由会把只读账号整个挡在门外', () => {
    const resolved = router.resolve('/datasets/t1/trend')
    expect(resolved.meta.permissions).toEqual(['dataset:view'])
  })

  /** 验证数据分区路由仅要求读取权限。 */
  it('⚠ 数据分区同样只挂读码：写码挂路由会把只读账号整个挡在门外', () => {
    const resolved = router.resolve('/datasets/t1/records')
    expect(resolved.meta.permissions).toEqual(['dataset:view'])
  })

  /** 验证子路由继承父级路由的查看权限。 */
  it('⚠ 子路由继承父级的权限码——子树不重写一份，两处各写必然漂', () => {
    const resolved = router.resolve('/datasets/t1/columns')
    expect(resolved.meta.permissions).toContain('dataset:view')
  })

  /** 验证详情路由不包含管理权限要求。 */
  it('⚠ 详情只挂读码：写码挂到路由上会把只读账号整个挡在门外', () => {
    const resolved = router.resolve('/datasets/t1/columns')
    expect(resolved.meta.permissions).not.toContain('dataset:manage')
  })

  /** 验证详情父路由配置了默认重定向。 */
  it('进详情默认落到列配置，而不是停在一个空壳上', () => {
    const index = router.getRoutes().find((route) => route.path === BASE)
    expect(index?.redirect).toBeDefined()
  })

  /** 验证详情子路由解析得到预期路由名称。 */
  it('带 :tableId 的详情路由不进左栏导航——那张表每一项都要有静态路径', () => {
    const resolved = router.resolve('/datasets/t1/columns')
    expect(resolved.name).toBe('dataset-table-columns')
  })
})

/** 验证独立趋势分析页的路由路径与权限模式。 */
describe('趋势分析页', () => {
  /** 验证趋势分析页注册了静态路径。 */
  it('有一条静态路径，故它进得了左栏导航', () => {
    expect(router.getRoutes().map((route) => route.path)).toContain('/trend')
  })

  /** 验证趋势分析页允许任一数据源读取权限访问。 */
  it('⚠ 按两个读码的下界放行：任一即可，不是全都要', () => {
    const resolved = router.resolve('/trend')
    expect([...(resolved.meta.permissions ?? [])].sort()).toEqual([
      'collect:view',
      'dataset:view',
    ])
    expect(resolved.meta.permissionMode).toBe('any')
  })
})
