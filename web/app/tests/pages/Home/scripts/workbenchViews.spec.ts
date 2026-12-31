/**
 * @fileoverview 验证工作台派生视图的按项目分组、可覆盖目标提取及重名检测规则。
 */
import { describe, expect, it } from 'vitest'

import type { DashboardSummary } from '@/api/dashboardWire'
import {
  groupByProject,
  hasNameClash,
  toImportTargets,
} from '@/pages/Home/scripts/workbenchViews'

/**
 * 构造大屏摘要数据。
 * @param id 大屏标识
 * @param projectId 所属项目标识
 * @param name 大屏名称
 */
function dashboard(
  id: string,
  projectId: string,
  name: string,
): DashboardSummary {
  return {
    id,
    projectId,
    name,
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    rowVersion: 1,
    schemaVersion: 1,
    isPublic: false,
    nodeCount: 0,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
  }
}

// 示例大屏列表
const ITEMS = [
  dashboard('d1', 'p1', '总览'),
  dashboard('d2', 'p1', '能耗'),
  dashboard('d3', 'p2', '产线'),
]

/** 大屏按项目分组契约。 */
describe('按项目分组', () => {
  /** 验证同一项目下的大屏归为一组并保持原顺序。 */
  it('同一个项目的屏收在一条上，顺序不变', () => {
    const grouped = groupByProject(ITEMS)

    expect(grouped.p1?.map((item) => item.id)).toEqual(['d1', 'd2'])
    expect(grouped.p2?.map((item) => item.id)).toEqual(['d3'])
  })

  /** 验证空输入返回空对象。 */
  it('一张屏都没有时给空对象而不是抛错', () => {
    expect(groupByProject([])).toEqual({})
  })
})

/** 导入可覆盖目标转换契约。 */
describe('可覆盖目标', () => {
  /** 验证仅保留标识与名称字段。 */
  it('只留 id 与名字，不把整条 summary 传进弹窗', () => {
    expect(toImportTargets(ITEMS)).toEqual([
      { id: 'd1', name: '总览' },
      { id: 'd2', name: '能耗' },
      { id: 'd3', name: '产线' },
    ])
  })
})

/** 同名大屏检测契约。 */
describe('重名判定', () => {
  /** 验证忽略前后空白后匹配相同名称判定为重名。 */
  it('名字一样就算重名，前后空白不算差异', () => {
    expect(hasNameClash(ITEMS, '  总览 ')).toBe(true)
  })

  /** 验证无同名大屏时返回假。 */
  it('没有同名的给 false', () => {
    expect(hasNameClash(ITEMS, '新屏')).toBe(false)
  })

  /** 验证空名称或纯空白名称判定为不重名。 */
  it('没有名字或名字全是空白时一律判不重名', () => {
    expect(hasNameClash(ITEMS, undefined)).toBe(false)
    expect(hasNameClash(ITEMS, '   ')).toBe(false)
  })
})
