/** @fileoverview 校验大屏引用控件的候选加载、异常降级手填、同项目缓存与项目切换竞态防护。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, provide, ref, type Ref } from 'vue'
import type { ConfigField, DtSelectOption, Page } from '@dt/contracts'
import { DtSelect } from '@dt/ui'

import type { DashboardSummary } from '@/api/dashboardWire'
import DashboardRefControl from '@/features/dashboard/controls/DashboardRefControl.vue'
import { resetProjectDashboards } from '@/features/dashboard/controls/dashboardOptions'
import { EDITOR_PROJECT_ID_KEY } from '@/features/dashboard/editorContext'

vi.mock('@/api/dashboard', () => ({ listDashboards: vi.fn() }))

const { listDashboards } = await import('@/api/dashboard')

// 测试用大屏引用字段定义
const FIELD: ConfigField = {
  key: 'target',
  label: '跳转到',
  type: 'dashboard-ref',
}

/**
 * 构造测试用大屏摘要记录。
 * @param id 大屏标识
 * @param name 大屏名称
 */
function summary(id: string, name: string): DashboardSummary {
  return {
    id,
    projectId: 'p-1',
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

/**
 * 将大屏摘要数组包装为分页响应结构。
 * @param items 当前页大屏摘要列表
 */
function page(items: DashboardSummary[]): Page<DashboardSummary> {
  return { items, page: 1, size: 100, total: items.length }
}

/** 可手动控制的异步响应对象。 */
interface Deferred<TValue> {
  promise: Promise<TValue>
  resolve: (value: TValue) => void
}

/** 创建可手动完成解析的延迟 Promise。 */
function deferred<TValue>(): Deferred<TValue> {
  /** 延迟 Promise 的默认空解析函数。 */
  let settle: (value: TValue) => void = () => undefined
  const promise = new Promise<TValue>((done) => {
    settle = done
  })
  return { promise, resolve: (value) => settle(value) }
}

/**
 * 在提供项目上下文的宿主组件内挂载大屏引用控件。
 * @param projectId 注入的项目标识引用，为 null 时不提供上下文
 * @param value 初始绑定大屏标识
 */
function mountRef(projectId: Ref<string | null> | null, value: unknown = '') {
  const host = defineComponent({
    /** 注入项目上下文并渲染大屏引用控件。 */
    setup() {
      if (projectId !== null) provide(EDITOR_PROJECT_ID_KEY, projectId)
      return () => h(DashboardRefControl, { field: FIELD, value })
    },
  })
  return mount(host)
}

/**
 * 从宿主包装器中获取大屏引用控件实例。
 * @param wrapper 宿主挂载包装器
 */
function control(wrapper: ReturnType<typeof mountRef>) {
  return wrapper.findComponent(DashboardRefControl)
}

/**
 * 提取下拉控件全部选项的显示文案。
 * @param wrapper 宿主挂载包装器
 */
function optionLabels(wrapper: ReturnType<typeof mountRef>): string[] {
  const options: readonly DtSelectOption[] = wrapper
    .findComponent(DtSelect)
    .props('options')
  return options.map((option) => option.label)
}

/**
 * 获取大屏引用控件最近一次抛出的 update 事件载荷。
 * @param wrapper 宿主挂载包装器
 */
function lastUpdate(wrapper: ReturnType<typeof mountRef>): unknown[] {
  const events = control(wrapper).emitted('update') ?? []
  return events.at(-1) ?? []
}

beforeEach(() => {
  resetProjectDashboards()
  vi.mocked(listDashboards).mockReset()
})

/** 有项目上下文时的候选展示与选择测试。 */
describe('有项目上下文', () => {
  /** 验证下拉选项列出当前项目下的大屏列表。 */
  it('下拉列出这个项目下的大屏', async () => {
    vi.mocked(listDashboards).mockResolvedValue(
      page([summary('d-1', '产线总览'), summary('d-2', '能耗看板')]),
    )

    const wrapper = mountRef(ref('p-1'))
    await flushPromises()

    expect(optionLabels(wrapper)).toStrictEqual([
      '（未选择）',
      '产线总览',
      '能耗看板',
    ])
    expect(vi.mocked(listDashboards).mock.calls[0]?.[0]).toMatchObject({
      projectId: 'p-1',
    })
  })

  /** 验证选中大屏时抛出对应标识。 */
  it('选一张大屏抛出它的 id', async () => {
    vi.mocked(listDashboards).mockResolvedValue(page([summary('d-2', '能耗')]))
    const wrapper = mountRef(ref('p-1'))
    await flushPromises()

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'd-2')
    await wrapper.vm.$nextTick()

    expect(lastUpdate(wrapper)).toStrictEqual(['d-2', false])
  })

  /** 验证选回未选择项时抛出 undefined 以清空配置。 */
  it('选回「未选择」是取消这一项的配置', async () => {
    vi.mocked(listDashboards).mockResolvedValue(page([summary('d-2', '能耗')]))
    const wrapper = mountRef(ref('p-1'), 'd-2')
    await flushPromises()

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', '')
    await wrapper.vm.$nextTick()

    expect(lastUpdate(wrapper)).toStrictEqual([undefined, false])
  })

  /** 验证已选标识不在候选中时补充占位选项并保留原值。 */
  it('已选的 id 不在列表里时补一条占位，不把它回显成未选择', async () => {
    vi.mocked(listDashboards).mockResolvedValue(page([summary('d-1', '总览')]))

    const wrapper = mountRef(ref('p-1'), 'd-9')
    await flushPromises()

    expect(wrapper.findComponent(DtSelect).props('modelValue')).toBe('d-9')
    expect(optionLabels(wrapper)).toContain('（列表外 d-9）')
  })
})

/** 候选不可用时的降级与手填测试。 */
describe('取不到候选', () => {
  /** 验证未注入项目上下文时提示失败并提供手填输入框。 */
  it('没人下发项目时显式说出来，并留一个手填框', () => {
    const wrapper = mountRef(null, 'd-7')

    expect(wrapper.text()).toContain('大屏列表加载失败')
    expect(wrapper.findComponent(DtSelect).exists()).toBe(false)
    expect(vi.mocked(listDashboards)).not.toHaveBeenCalled()
  })

  /** 验证拉取接口失败时显示错误提示且不展示空下拉。 */
  it('拉取失败时同样显式说出来，而不是给一个空下拉', async () => {
    vi.mocked(listDashboards).mockRejectedValue(new Error('boom'))

    const wrapper = mountRef(ref('p-1'))
    await flushPromises()

    expect(wrapper.text()).toContain('大屏列表加载失败')
    expect(wrapper.findComponent(DtSelect).exists()).toBe(false)
  })

  /** 验证降级模式下手动输入的大屏标识正常上抛。 */
  it('手填的 id 照样上抛', async () => {
    const wrapper = mountRef(null)

    await wrapper.find('.dt-input__el').setValue('d-手填')

    expect(lastUpdate(wrapper)).toStrictEqual(['d-手填', false])
  })
})

/** 项目候选缓存与切换竞态测试。 */
describe('缓存与竞态', () => {
  /** 验证同一项目多次挂载仅发起一次候选请求。 */
  it('同一个项目只拉一次，一张屏上放几个字段也不重复请求', async () => {
    vi.mocked(listDashboards).mockResolvedValue(page([summary('d-1', '总览')]))

    const first = mountRef(ref('p-1'))
    const second = mountRef(ref('p-1'))
    await flushPromises()

    expect(vi.mocked(listDashboards)).toHaveBeenCalledTimes(1)
    expect(optionLabels(first)).toStrictEqual(optionLabels(second))
  })

  /** 验证旧项目延迟返回的响应不会覆盖新项目候选列表。 */
  it('换了项目之后，旧项目慢一步的响应不许覆盖新项目的候选', async () => {
    const slow = deferred<Page<DashboardSummary>>()
    const fast = deferred<Page<DashboardSummary>>()
    vi.mocked(listDashboards)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const projectId = ref<string | null>('p-1')
    const wrapper = mountRef(projectId)

    projectId.value = 'p-2'
    await wrapper.vm.$nextTick()
    fast.resolve(page([summary('d-2', '新项目的屏')]))
    await flushPromises()
    slow.resolve(page([summary('d-1', '旧项目的屏')]))
    await flushPromises()

    expect(optionLabels(wrapper)).toStrictEqual(['（未选择）', '新项目的屏'])
  })

  /** 验证切换项目时立即清空旧项目候选列表。 */
  it('换项目的一瞬间先清空旧候选，不让它顶着新项目的名字', async () => {
    vi.mocked(listDashboards).mockResolvedValue(page([summary('d-1', '总览')]))
    const projectId = ref<string | null>('p-1')
    const wrapper = mountRef(projectId)
    await flushPromises()

    projectId.value = 'p-2'
    await wrapper.vm.$nextTick()

    expect(optionLabels(wrapper)).toStrictEqual(['（未选择）'])
  })
})
