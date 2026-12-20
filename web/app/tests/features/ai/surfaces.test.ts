/**
 * @fileoverview 校验工作面注册、注销隔离以及客户端工具派发与未支持错误契约。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantToolCall } from '@dt/contracts'
import {
  __resetSurfaces,
  activeSurface,
  clearSurface,
  runClientTool,
  setSurface,
  UnsupportedTool,
  type AiSurface,
} from '@/features/ai/surfaces'

/**
 * 构造指定名称的模拟客户端工具调用。
 * @param name 工具名称
 */
function call(name: string): AssistantToolCall {
  return { call_id: 'c1', name, arguments: {} }
}

/**
 * 构造可覆盖字段的模拟工作面对象。
 * @param overrides 需要覆盖的工作面属性
 */
function surface(overrides: Partial<AiSurface> = {}): AiSurface {
  return {
    kind: 'dashboard-editor',
    label: '大屏编辑器',
    snapshot: () => ({ nodes: 3 }),
    tools: ['dashboard.read_canvas'],
    run: vi.fn().mockResolvedValue({ ok: true }),
    ...overrides,
  }
}

afterEach(() => {
  __resetSurfaces()
})

/** 测试工作面的注册、替换与安全注销行为。 */
describe('工作面注册', () => {
  /** 验证未注册工作面时当前工作面为空。 */
  it('没登记时没有工作面', () => {
    expect(activeSurface()).toBeNull()
  })

  /** 验证注册工作面后可正确读取。 */
  it('登记之后读得到', () => {
    setSurface(surface())
    expect(activeSurface()?.label).toBe('大屏编辑器')
  })

  /** 验证后注册的工作面会覆盖先前工作面。 */
  it('后登记的顶掉先前那个', () => {
    setSurface(surface())
    setSurface(surface({ kind: 'twin-editor', label: '孪生编辑器' }))
    expect(activeSurface()?.kind).toBe('twin-editor')
  })

  /** 验证注销当前匹配的工作面后状态归空。 */
  it('撤掉自己那一个', () => {
    setSurface(surface())
    clearSurface('dashboard-editor')
    expect(activeSurface()).toBeNull()
  })

  /** 验证注销非当前工作面时不会误清活跃工作面。 */
  it('撤别人的那一个不动当前的', () => {
    setSurface(surface({ kind: 'twin-editor' }))
    clearSurface('dashboard-editor')
    expect(activeSurface()?.kind).toBe('twin-editor')
  })

  /** 验证同类工作面的旧实例卸载时保留新实例。 */
  it('同类页面的旧实例卸载时保留新实例', () => {
    const oldPage = surface()
    const newPage = surface()
    setSurface(oldPage)
    setSurface(newPage)
    clearSurface(oldPage)
    expect(activeSurface()).toBe(newPage)
  })
})

/** 测试客户端工具在当前工作面上的派发与异常行为。 */
describe('客户端工具的执行', () => {
  /** 验证已支持工具在当前工作面上正常执行并返回结果。 */
  it('这一页实现了就跑', async () => {
    const run = vi.fn().mockResolvedValue({ done: true })
    setSurface(surface({ run }))
    await expect(runClientTool(call('dashboard.read_canvas'))).resolves.toEqual(
      { done: true },
    )
    expect(run).toHaveBeenCalledOnce()
  })

  /** 验证无活跃工作面时抛出不支持工具异常。 */
  it('没有工作面时抛', async () => {
    await expect(runClientTool(call('dashboard.read_canvas'))).rejects.toThrow(
      UnsupportedTool,
    )
  })

  /** 验证工作面未实现目标工具时抛出不支持异常且不执行处理器。 */
  it('这一页没实现的工具抛，而不是静默成功', async () => {
    const run = vi.fn()
    setSurface(surface({ run }))
    await expect(
      runClientTool(call('dashboard.write_binding')),
    ).rejects.toThrow(UnsupportedTool)
    expect(run).not.toHaveBeenCalled()
  })

  /** 验证不支持异常消息中包含目标工具名称。 */
  it('抛出来的话里带着工具名，模型才知道换哪一条路', async () => {
    setSurface(surface())
    await expect(
      runClientTool(call('dashboard.write_binding')),
    ).rejects.toThrow(/dashboard\.write_binding/)
  })
})
