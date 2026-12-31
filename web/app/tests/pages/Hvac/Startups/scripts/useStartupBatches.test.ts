/**
 * @fileoverview 开机事件批次查询与重算入队状态管理测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { StartupBatch, StartupBatches } from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { useStartupBatches } from '@/pages/Hvac/Startups/scripts/useStartupBatches'

const STAMP = '2026-08-12T02:00:00.000Z' // 测试用固定时间戳

// 测试用抽取时间窗
const WINDOW = {
  window_start: '2023-01-01T00:00:00.000Z',
  window_end: '2026-08-01T00:00:00.000Z',
}

/**
 * 构造开机事件批次测试数据。
 * @param over 需要覆盖的批次字段
 */
function batch(over: Partial<StartupBatch> = {}): StartupBatch {
  return {
    id: 'b1',
    status: 'ready',
    is_current: true,
    params_fingerprint: 'abc',
    logic_version: 3,
    window_start: '2026-01-01T00:00:00.000Z',
    window_end: '2026-08-01T00:00:00.000Z',
    shard_total: 8,
    shard_done: 8,
    episode_count: 120,
    unmatched_exclusion_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造房间批次列表响应测试数据。
 * @param over 需要覆盖的响应字段
 */
function batches(over: Partial<StartupBatches> = {}): StartupBatches {
  return {
    items: [batch()],
    current: batch(),
    coverage: [{ running_set: ['K01'], usable_count: 42 }],
    expected_fingerprint: 'abc',
    is_stale: false,
    source_range: { start: '2023-01-01T00:00:00.000Z', end: WINDOW.window_end },
    ...over,
  }
}

beforeEach(() => {
  vi.spyOn(hvac, 'getStartupBatches').mockResolvedValue(batches())
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 开机事件批次状态管理测试。 */
describe('useStartupBatches', () => {
  /** 验证未选择房间时不发起请求并清空旧数据。 */
  it('没选房间时不发请求，并把上一个房间的数据清干净', async () => {
    const roomId = ref('r1')
    const view = useStartupBatches(() => roomId.value)
    await view.load()
    expect(view.current.value).not.toBeNull()

    roomId.value = ''
    await view.load()
    expect(hvac.getStartupBatches).toHaveBeenCalledTimes(1)
    expect(view.current.value).toBeNull()
    expect(view.coverage.value).toEqual([])
    expect(view.isStale.value).toBe(false)
  })

  /** 验证运行中状态和批次存在状态由当前批次推导。 */
  it('running 状态由当前批次推导', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ current: batch({ status: 'running' }) }),
    )
    const view = useStartupBatches(() => 'r1')
    await view.load()
    expect(view.isRunning.value).toBe(true)
    expect(view.hasBatch.value).toBe(true)
  })

  /** 验证批次加载失败时暴露错误提示。 */
  it('取不回来时说出原因', async () => {
    vi.mocked(hvac.getStartupBatches).mockRejectedValue(new Error('boom'))
    const view = useStartupBatches(() => 'r1')
    await view.load()
    expect(view.error.value).toContain('请求失败')
  })

  /** 验证重建批次透传调用方指定的时间窗并刷新状态。 */
  it('抽取用调用方给的时间窗，不再拿上一批次的窗口顶上', async () => {
    const rebuild = vi.spyOn(hvac, 'rebuildStartupBatches').mockResolvedValue({
      batch_id: 'b2',
      status: 'running',
      shard_total: 44,
      window_start: WINDOW.window_start,
      window_end: WINDOW.window_end,
      is_clamped: false,
    })
    const view = useStartupBatches(() => 'r1')
    await view.load()
    expect(await view.rebuild(WINDOW)).not.toBeNull()
    expect(rebuild).toHaveBeenCalledWith('r1', WINDOW)
    expect(rebuild).not.toHaveBeenCalledWith('r1', {
      window_start: '2026-01-01T00:00:00.000Z',
      window_end: '2026-08-01T00:00:00.000Z',
    })
    expect(hvac.getStartupBatches).toHaveBeenCalledTimes(2)
  })

  /** 验证无历史批次的房间仍可发起首次抽取请求。 */
  it('还没抽取过的房间照样发得出请求——那正是第一次抽取', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ current: null }),
    )
    const rebuild = vi.spyOn(hvac, 'rebuildStartupBatches').mockResolvedValue({
      batch_id: 'b2',
      status: 'running',
      shard_total: 44,
      window_start: WINDOW.window_start,
      window_end: WINDOW.window_end,
      is_clamped: false,
    })
    const view = useStartupBatches(() => 'r1')
    await view.load()
    expect(await view.rebuild(WINDOW)).not.toBeNull()
    expect(rebuild).toHaveBeenCalledWith('r1', WINDOW)
  })

  /** 验证重算被拒绝时记录错误并复位提交状态。 */
  it('已经有一次在跑时后端拒绝，原因要显示出来', async () => {
    vi.spyOn(hvac, 'rebuildStartupBatches').mockRejectedValue(new Error('boom'))
    const view = useStartupBatches(() => 'r1')
    await view.load()
    expect(await view.rebuild(WINDOW)).toBeNull()
    expect(view.error.value).toContain('请求失败')
    expect(view.rebuilding.value).toBe(false)
  })
})
