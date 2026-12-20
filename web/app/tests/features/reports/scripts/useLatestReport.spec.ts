/** @fileoverview 验证最新报告轮询的防竞态、原件缓存复用与错误透传行为。 */
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReportRender } from '@dt/contracts'
import type { LatestReport } from '@/features/reports/scripts/latestReport'
import { useLatestReport } from '@/features/reports/scripts/useLatestReport'

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  previewBytes: vi.fn(),
}))
vi.mock('@/features/reports/scripts/latestReport', () => ({
  findLatestReport: mocks.find,
}))
vi.mock('@/api/reports', () => ({
  previewReportFile: mocks.previewBytes,
}))

/**
 * 构造测试用报告渲染记录。
 * @param id 报告渲染记录标识
 */
function record(id: string): ReportRender {
  return {
    id,
    template_id: 't1',
    schedule_id: null,
    period: '2026-11',
    granularity: 'month',
    timezone: 'Asia/Shanghai',
    kind: 'render',
    status: 'succeeded',
    warnings: [],
    error: null,
    created_at: '2026-11-17T00:00:00Z',
    started_at: null,
    finished_at: null,
  }
}

const Harness = defineComponent({
  props: {
    code: { type: String, default: 'green' },
    seconds: { type: Number, default: 0 },
    allowed: { type: Boolean, default: true },
  },
  /**
   * 绑定报告轮询组合式函数并渲染结果与错误。
   * @param props 组件入参
   */
  setup(props) {
    const state = useLatestReport(
      () => props.code,
      () => props.seconds,
      () => props.allowed,
    )
    return () =>
      h('div', [
        h('span', state.document.value?.record.id ?? ''),
        h('p', state.error.value),
      ])
  },
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.previewBytes.mockResolvedValue(new Blob(['Word']))
})
afterEach(() => vi.useRealTimers())

/** 验证最新报告轮询与状态更新契约。 */
describe('报告刷新', () => {
  /** 验证旧模板的慢响应不会覆盖新模板报告。 */
  it('旧模板慢响应不能覆盖新模板报告', async () => {
    vi.useFakeTimers()
    let resolveOld: ((value: LatestReport) => void) | undefined
    mocks.find
      .mockImplementationOnce(
        () =>
          new Promise<LatestReport>((resolve) => {
            resolveOld = resolve
          }),
      )
      .mockResolvedValueOnce({ name: '新报告', record: record('new') })
    const wrapper = mount(Harness, { props: { code: 'old' } })
    await wrapper.setProps({ code: 'new' })
    await vi.advanceTimersByTimeAsync(250)
    await flushPromises()
    resolveOld?.({ name: '旧报告', record: record('old') })
    await flushPromises()
    expect(wrapper.text()).toContain('new')
    expect(wrapper.text()).not.toContain('old')
    expect(mocks.previewBytes).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证相同记录不重复拉取原件且卸载时清理轮询定时器。 */
  it('刷新相同成功记录不重复拉取只读原件，卸载清理轮询', async () => {
    vi.useFakeTimers()
    const clear = vi.spyOn(globalThis, 'clearInterval')
    mocks.find.mockResolvedValue({ name: '报告', record: record('same') })
    const wrapper = mount(Harness, { props: { seconds: 1 } })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(10000)
    await flushPromises()
    expect(mocks.find).toHaveBeenCalledTimes(2)
    expect(mocks.previewBytes).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    expect(clear).toHaveBeenCalled()
    clear.mockRestore()
  })

  /** 验证无权限时不发起请求且加载失败时保留原始错误信息。 */
  it('没有权限不读取报告，加载失败保留真实错误信息', async () => {
    const wrapper = mount(Harness, { props: { allowed: false } })
    await flushPromises()
    expect(mocks.find).not.toHaveBeenCalled()
    mocks.find.mockRejectedValueOnce(new Error('连接不可用'))
    await wrapper.setProps({ allowed: true })
    await flushPromises()
    expect(wrapper.text()).toContain('连接不可用')
    wrapper.unmount()
  })
})
