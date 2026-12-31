/**
 * @fileoverview 验证工作台弹窗开关状态的互斥切换、目标重置及多实例隔离。
 */
import { describe, expect, it } from 'vitest'

import type { DashboardSummary } from '@/api/dashboardWire'
import { WORKBENCH_DIALOGS } from '@/pages/Home/scripts/dialogs'
import { useWorkbenchDialogs } from '@/pages/Home/scripts/useWorkbenchDialogs'

/**
 * 构造大屏摘要数据。
 * @param id 大屏标识
 */
function dashboard(id: string): DashboardSummary {
  return {
    id,
    projectId: 'p-1',
    name: id,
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

/** 工作台弹窗开关状态契约。 */
describe('弹窗开关', () => {
  /** 验证初始状态下所有弹窗均关闭。 */
  it('一开始一个都不开', () => {
    const dialogs = useWorkbenchDialogs()
    expect(dialogs.openName.value).toBeNull()
    for (const name of WORKBENCH_DIALOGS) {
      expect(dialogs.isOpen(name)).toBe(false)
    }
  })

  /** 验证打开某个弹窗时其余弹窗保持关闭。 */
  it('开一个就只有这一个是开的', () => {
    const dialogs = useWorkbenchDialogs()
    dialogs.open('share', dashboard('d-1'))
    expect(dialogs.isOpen('share')).toBe(true)
    expect(dialogs.isOpen('validate')).toBe(false)
  })

  /** 验证切换弹窗时同步替换或清空目标大屏。 */
  it('换弹窗时目标一起换，不留上一个的', () => {
    const dialogs = useWorkbenchDialogs()
    dialogs.open('share', dashboard('d-1'))
    dialogs.open('template-library')
    expect(dialogs.target.value).toBeNull()
  })

  /** 验证关闭弹窗后同步清空打开名称与目标大屏。 */
  it('关掉之后开关与目标都清干净', () => {
    const dialogs = useWorkbenchDialogs()
    dialogs.open('validate', dashboard('d-2'))
    dialogs.close()
    expect(dialogs.openName.value).toBeNull()
    expect(dialogs.target.value).toBeNull()
  })

  /** 验证不同实例间的弹窗开关状态相互独立。 */
  it('两次调用之间互不影响——不是模块级单例', () => {
    const first = useWorkbenchDialogs()
    const second = useWorkbenchDialogs()
    first.open('import')
    expect(second.isOpen('import')).toBe(false)
  })
})
