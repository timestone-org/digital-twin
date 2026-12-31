/** @fileoverview 训练记录主查看入口、更多菜单和权限状态契约。 */
import type { ModelingRunSummary } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtTooltip } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RunActions from '@/pages/Modeling/Runs/components/RunActions.vue'
import { useAuthStore } from '@/stores/auth'
// 训练记录测试夹具
const RUN: ModelingRunSummary = {
  id: 'r1',
  pipeline_id: 'p1',
  status: 'succeeded',
  trigger: 'manual',
  started_at: null,
  finished_at: null,
  duration_ms: null,
  row_count: 10,
  is_source_truncated: false,
  is_keeping_frames: false,
  error_text: null,
  created_by_name: '分析员',
  created_at: '2026-11-03T00:00:00Z',
  publication_status: 'not_requested',
}
const wrappers: VueWrapper[] = []
beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
})
afterEach(() => {
  for (const wrapper of wrappers) wrapper.unmount()
  wrappers.length = 0
  vi.restoreAllMocks()
})
/**
 * 挂载训练记录操作区组件。
 * @param run 训练记录摘要
 * @param canPublish 是否允许发布操作
 */
function open(run = RUN, canPublish = true) {
  const wrapper = mount(RunActions, {
    props: { run, canPublish },
    attachTo: document.body,
    global: { stubs: { Teleport: true } },
  })
  wrappers.push(wrapper)
  return wrapper
}
/**
 * 打开训练记录更多操作菜单。
 * @param wrapper 组件挂载包装器
 */
async function openMenu(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('button[aria-label="训练记录更多操作"]').trigger('click')
  await flushPromises()
}
/**
 * 打开菜单并点击指定名称的操作项。
 * @param wrapper 组件挂载包装器
 * @param name 菜单动作文本
 */
async function pick(wrapper: VueWrapper, name: string): Promise<void> {
  await openMenu(wrapper)
  const action = wrapper
    .findAll('[role="menuitem"]')
    .find((item) => item.text() === name)
  if (!action) throw new Error(`缺少菜单动作：${name}`)
  await action.trigger('click')
  await flushPromises()
}
/** 验证操作区仅展示查看按钮与更多图标且不混入发布状态。 */
it('操作区仅显示文字查看按钮与32px更多图标，发布状态不再混入操作', async () => {
  const wrapper = open({ ...RUN, publication_status: 'published' })
  const buttons = wrapper.findAll('button')
  expect(buttons).toHaveLength(2)
  expect(buttons[0]?.text()).toBe('查看结果')
  expect(buttons[0]?.attributes('aria-label')).toBe('查看训练结果')
  const more = wrapper.get('button[aria-label="训练记录更多操作"]')
  expect(more.classes()).toContain('dt-btn--icon-only')
  expect(more.classes()).toContain('dt-btn--sm')
  expect(wrapper.text()).not.toContain('已发布')
  expect(wrapper.find('.dt-tag').exists()).toBe(false)
  await openMenu(wrapper)
  expect(
    wrapper.findAll('[role="menuitem"]').map((item) => item.text()),
  ).toEqual(['发布模型', '删除记录'])
  expect(wrapper.findAll('[role="menuitem"]').at(-1)?.classes()).toContain(
    'dt-menu__item--danger',
  )
})
/** 验证发布与删除菜单项转发当前记录并自动关闭菜单。 */
it('发布与删除从文字菜单转发当前训练记录，执行后关闭菜单', async () => {
  const wrapper = open()
  await pick(wrapper, '发布模型')
  expect(wrapper.emitted('publish')).toEqual([[RUN]])
  expect(wrapper.find('[role="menu"]').exists()).toBe(false)
  await pick(wrapper, '删除记录')
  expect(wrapper.emitted('remove')).toEqual([[RUN]])
  expect(wrapper.find('[role="menu"]').exists()).toBe(false)
})
/** 验证取消中或无运行权限的在途记录隐藏无可用项的更多菜单。 */
it('取消中或无运行权限的在途记录不出现无可用项的菜单', async () => {
  const cancelling = { ...RUN, status: 'cancelling' as const }
  const wrapper = open(cancelling)
  expect(wrapper.find('button[aria-label="训练记录更多操作"]').exists()).toBe(
    false,
  )
  await wrapper.get('button[aria-label="查看训练结果"]').trigger('click')
  expect(wrapper.emitted('detail')).toEqual([[cancelling]])

  vi.mocked(useAuthStore().can).mockReturnValue(false)
  const noPerm = open({ ...RUN, status: 'running' })
  expect(noPerm.find('button[aria-label="训练记录更多操作"]').exists()).toBe(
    false,
  )
})
/** 验证在途状态且具备运行权限时提供取消训练动作。 */
it.each(['pending', 'running'] as const)(
  '在途%s有运行权限时提供取消训练动作',
  async (status) => {
    const target = { ...RUN, status }
    const wrapper = open(target)
    await pick(wrapper, '取消训练')
    expect(wrapper.emitted('cancel')).toEqual([[target]])
  },
)
/** 验证在途训练记录初始发布状态为 pending 时仍允许单行取消训练。 */
it.each(['pending', 'running'] as const)(
  '在途%s记录处于初始待发布状态时取消训练仍可点击并触发事件',
  async (status) => {
    vi.mocked(useAuthStore().can).mockImplementation((codes) =>
      codes.includes(PERMISSION_CODES.modelingRun),
    )
    const target = {
      ...RUN,
      status,
      publication_status: 'pending' as const,
    }
    const wrapper = open(target, true)
    await openMenu(wrapper)
    const cancel = wrapper
      .findAll('[role="menuitem"]')
      .find((item) => item.text() === '取消训练')
    expect(cancel).toBeDefined()
    expect(cancel?.attributes('disabled')).toBeUndefined()
    await cancel?.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('cancel')).toEqual([[target]])
  },
)
/** 验证在途训练记录在写操作不可用时禁用取消训练动作。 */
it('在途记录处于写操作不可用状态时禁用取消训练且不触发事件', async () => {
  vi.mocked(useAuthStore().can).mockImplementation((codes) =>
    codes.includes(PERMISSION_CODES.modelingRun),
  )
  const target = {
    ...RUN,
    status: 'running' as const,
    publication_status: 'pending' as const,
  }
  const wrapper = open(target, false)
  await openMenu(wrapper)
  const cancel = wrapper
    .findAll('[role="menuitem"]')
    .find((item) => item.text() === '取消训练')
  expect(cancel).toBeDefined()
  expect(cancel?.attributes('disabled')).not.toBeUndefined()
  await cancel?.trigger('click')
  await flushPromises()
  expect(wrapper.emitted('cancel')).toBeUndefined()
})
/** 验证业务忙碌或发布中时禁用菜单项但查看结果可用。 */
it.each([
  ['业务忙碌', false, 'not_requested'],
  ['正在发布', true, 'pending'],
] as const)(
  '%s时保留菜单禁用项，查看结果仍可用',
  async (_name, canPublish, publicationStatus) => {
    const target = { ...RUN, publication_status: publicationStatus }
    const wrapper = open(target, canPublish)
    await openMenu(wrapper)
    const items = wrapper.findAll('[role="menuitem"]')
    expect(items).toHaveLength(2)
    expect(
      items.every((item) => item.attributes('disabled') !== undefined),
    ).toBe(true)
    for (const item of items) await item.trigger('click')
    expect(wrapper.emitted('publish')).toBeUndefined()
    expect(wrapper.emitted('remove')).toBeUndefined()
    const detail = wrapper.get('button[aria-label="查看训练结果"]')
    expect(detail.attributes('disabled')).toBeUndefined()
    await detail.trigger('click')
    expect(wrapper.emitted('detail')).toEqual([[target]])
  },
)
/** 验证发布权限同时具备删除终态训练记录的能力。 */
it('发布权限同时允许删除终态训练记录', async () => {
  vi.mocked(useAuthStore().can).mockImplementation((codes) =>
    codes.includes(PERMISSION_CODES.modelingPublish),
  )
  const wrapper = open()
  await openMenu(wrapper)
  expect(
    wrapper.findAll('[role="menuitem"]').map((item) => item.text()),
  ).toEqual(['发布模型', '删除记录'])
})
/** 验证仅管理权限无法删除终态训练记录。 */
it.each(['succeeded', 'failed', 'cancelled'] as const)(
  '仅管理权限不能删除终态%s训练记录',
  (status) => {
    vi.mocked(useAuthStore().can).mockImplementation((codes) =>
      codes.includes(PERMISSION_CODES.modelingManage),
    )
    const target = { ...RUN, status }
    const wrapper = open(target)
    expect(wrapper.find('button[aria-label="训练记录更多操作"]').exists()).toBe(
      false,
    )
  },
)
/** 验证只读账号可查看结果且不显示更多操作菜单。 */
it('只读账号也能从训练记录直接查看结果，菜单不出现', async () => {
  vi.mocked(useAuthStore().can).mockReturnValue(false)
  const wrapper = open(RUN, false)
  expect(wrapper.find('button[aria-label="训练记录更多操作"]').exists()).toBe(
    false,
  )
  await wrapper.get('button[aria-label="查看训练结果"]').trigger('click')
  expect(wrapper.emitted('detail')).toEqual([[RUN]])
})
/** 验证更多操作按钮的提示文字与菜单无障碍关联属性。 */
it('更多图标保留中文提示和菜单ARIA关联', async () => {
  const wrapper = open()
  const trigger = wrapper.get('button[aria-label="训练记录更多操作"]')
  expect(trigger.attributes('aria-expanded')).toBe('false')
  expect(trigger.attributes('aria-haspopup')).toBe('menu')
  const tip = wrapper.getComponent(DtTooltip)
  await tip.trigger('mouseenter')
  const tooltip = document.querySelector('[role="tooltip"]')
  expect(tooltip?.textContent).toBe('训练记录更多操作')
  expect(trigger.attributes('aria-describedby')).toBe(tooltip?.id)
  await openMenu(wrapper)
  expect(trigger.attributes('aria-expanded')).toBe('true')
  expect(wrapper.get('[role="dialog"]').attributes('id')).toBe(
    trigger.attributes('aria-controls'),
  )
})

/** 验证失败或已取消记录在具备发布权限时仅可删除不可发布。 */
it.each(['failed', 'cancelled'] as const)(
  '只有发布权限的%s记录可删除但不能发布',
  async (status) => {
    vi.mocked(useAuthStore().can).mockImplementation((codes) =>
      codes.includes(PERMISSION_CODES.modelingPublish),
    )
    const wrapper = open({ ...RUN, status })
    await openMenu(wrapper)
    expect(
      wrapper.findAll('[role="menuitem"]').map((item) => item.text()),
    ).toEqual(['删除记录'])
    expect(wrapper.find('button[aria-label="查看训练结果"]').exists()).toBe(
      true,
    )
  },
)
