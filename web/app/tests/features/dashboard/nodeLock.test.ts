/** @fileoverview 节点锁定判定、祖先继承锁定与锁定状态更新的单元测试。 */
import type { DashboardNodePayload } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  NODE_LOCKED_KEY,
  configWithLocked,
  isEffectivelyLocked,
  isNodeLocked,
  lockedNodeIdsOf,
} from '@/features/dashboard/nodeLock'

/**
 * 构造测试用看板节点。
 * @param id 节点标识
 * @param over 需要覆盖的节点字段
 */
function node(
  id: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
    ...over,
  }
}

/** 验证节点锁定相关工具函数的契约行为。 */
describe('nodeLock', () => {
  /** 验证仅布尔值 true 被判定为锁定状态。 */
  it('只有 __locked === true 才算锁定，其它真值不误判', () => {
    expect(isNodeLocked(node('a'))).toBe(false)
    expect(
      isNodeLocked(node('a', { configJson: { [NODE_LOCKED_KEY]: false } })),
    ).toBe(false)
    expect(
      isNodeLocked(node('a', { configJson: { [NODE_LOCKED_KEY]: 'true' } })),
    ).toBe(false)
    expect(
      isNodeLocked(node('a', { configJson: { [NODE_LOCKED_KEY]: true } })),
    ).toBe(true)
  })

  /** 验证祖先节点锁定时后代节点均视为有效锁定。 */
  it('祖先容器锁定时，后代节点同样视为有效锁定', () => {
    const nodes = [
      node('root', { configJson: { [NODE_LOCKED_KEY]: true } }),
      node('child', { parentId: 'root' }),
      node('grand', { parentId: 'child' }),
      node('free'),
    ]

    expect(isEffectivelyLocked('root', nodes)).toBe(true)
    expect(isEffectivelyLocked('child', nodes)).toBe(true)
    expect(isEffectivelyLocked('grand', nodes)).toBe(true)
    expect(isEffectivelyLocked('free', nodes)).toBe(false)
    expect(isEffectivelyLocked('missing', nodes)).toBe(false)
    expect([...lockedNodeIdsOf(nodes)].sort()).toEqual([
      'child',
      'grand',
      'root',
    ])
  })

  /** 验证父链成环时锁定检查能够安全终止。 */
  it('父链脏数据成环时正常终止，不死循环', () => {
    const nodes = [node('a', { parentId: 'b' }), node('b', { parentId: 'a' })]

    expect(isEffectivelyLocked('a', nodes)).toBe(false)
    expect([...lockedNodeIdsOf(nodes)]).toEqual([])
  })

  /** 验证锁定与解锁的配置更新结果以及同态返回 null。 */
  it('锁定写 true、解锁删键，重复设置同态返回 null', () => {
    const unlocked = node('a', { configJson: { title: '功耗' } })
    expect(configWithLocked(unlocked, false)).toBeNull()

    const lockedConfig = configWithLocked(unlocked, true)
    expect(lockedConfig).toEqual({ title: '功耗', [NODE_LOCKED_KEY]: true })

    const locked = node('a', { configJson: lockedConfig ?? {} })
    expect(configWithLocked(locked, true)).toBeNull()

    const restored = configWithLocked(locked, false)
    expect(restored).toEqual({ title: '功耗' })
    expect(NODE_LOCKED_KEY in (restored ?? {})).toBe(false)
  })
})
