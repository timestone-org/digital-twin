/**
 * @fileoverview 大屏卡片的展示状态、权限控制、菜单动作、内联重命名与比例角标契约测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { PERMISSION_CODES } from '@dt/contracts'

import type { DashboardSummary } from '@/api/dashboardWire'
import DashboardCard from '@/pages/Home/components/DashboardCard.vue'
import DashboardThumbnail from '@/pages/Home/components/DashboardThumbnail.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('@/api/dashboardThumbnail', () => ({
  getDashboardThumbnail: vi.fn().mockResolvedValue(null),
}))

// 测试用完整大屏权限集合
const ALL_CODES = [
  PERMISSION_CODES.dashboardView,
  PERMISSION_CODES.dashboardEdit,
  PERMISSION_CODES.dashboardManage,
]

/**
 * 构造测试用大屏摘要对象。
 * @param over 需要覆盖的摘要字段
 */
function dashboard(over: Partial<DashboardSummary> = {}): DashboardSummary {
  return {
    id: 'd-1',
    projectId: 'p-1',
    name: '产线总览',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    rowVersion: 7,
    schemaVersion: 1,
    isPublic: false,
    nodeCount: 12,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
    ...over,
  }
}

/**
 * 写入指定权限集合的登录态用户信息。
 * @param permissions 授予的权限码列表
 */
function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'u',
    role: { name: 'r' },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  } as never
  auth.accessToken = 'token'
}

/**
 * 挂载大屏卡片组件并附加到文档节点。
 * @param over 需要覆盖的摘要字段
 */
function render(over: Partial<DashboardSummary> = {}): VueWrapper {
  return mount(DashboardCard, {
    props: { dashboard: dashboard(over) },
    attachTo: document.body,
  })
}

/**
 * 点击更多操作按钮打开卡片菜单。
 * @param wrapper 卡片组件包装器
 */
async function openMenu(wrapper: VueWrapper): Promise<void> {
  const trigger = wrapper
    .findAll('button')
    .find((button) => button.attributes('aria-haspopup') === 'menu')
  await trigger?.trigger('click')
  await flushPromises()
}

/**
 * 查找包含指定文案的菜单项节点。
 * @param label 目标菜单项文案
 */
function menuItem(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.includes(label) === true,
  )
}

beforeEach(() => {
  setActivePinia(createPinia())
  signIn(ALL_CODES)
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** 验证卡片基础信息、发布状态、忙碌遮罩与缩略图属性传递。 */
describe('卡片展示', () => {
  /** 验证卡片展示名称、版本号与相对更新时间。 */
  it('给出名字、版本与相对更新时间', () => {
    const text = render({ updatedAt: new Date().toISOString() }).text()
    expect(text).toContain('产线总览')
    expect(text).toContain('v7')
    expect(text).toContain('刚刚')
  })

  /** 验证公开大屏展示已发布角标而未公开大屏不展示。 */
  it('公开的屏挂「已发布」角标，未公开的不挂', () => {
    expect(render({ isPublic: true }).text()).toContain('已发布')
    expect(render({ isPublic: false }).text()).not.toContain('已发布')
  })

  /** 验证忙碌状态显示遮罩及对应状态文案。 */
  it('busy 时盖忙碌遮罩并写出文案', () => {
    const wrapper = mount(DashboardCard, {
      props: { dashboard: dashboard(), busy: true, busyLabel: '复制中…' },
    })
    const mask = wrapper.get('[data-test="card-busy"]')
    expect(mask.text()).toContain('复制中…')
  })

  /** 验证缩略图组件透传无缩略图标记。 */
  it('把列表报的「有没有缩略图」交给缩略图，没有图的屏不去取', () => {
    const bare = render({ hasThumbnail: false })
    expect(bare.getComponent(DashboardThumbnail).props('hasThumbnail')).toBe(
      false,
    )
    bare.unmount()
  })

  /** 验证非忙碌状态不渲染遮罩元素。 */
  it('不忙时没有遮罩', () => {
    expect(render().find('[data-test="card-busy"]').exists()).toBe(false)
  })
})

/** 验证悬浮操作按钮与点击卡片空白处的事件与权限行为。 */
describe('悬浮层与卡片点击', () => {
  /** 验证预览按钮展示文字并触发 preview 事件。 */
  it('预览按钮带文字且发 preview', async () => {
    const wrapper = render()
    const btn = wrapper.get('[data-test="card-preview"]')
    expect(btn.text()).toContain('预览')
    await btn.trigger('click')
    expect(wrapper.emitted('preview')).toHaveLength(1)
  })

  /** 验证有编辑权限时展示编辑按钮并触发 edit 事件。 */
  it('有编辑权时给带文字的编辑按钮，发 edit', async () => {
    const wrapper = render()
    const btn = wrapper.get('[data-test="card-edit"]')
    expect(btn.text()).toContain('编辑')
    await btn.trigger('click')
    expect(wrapper.emitted('edit')).toHaveLength(1)
  })

  /** 验证仅读权限时不渲染编辑按钮。 */
  it('只有读权限时不画编辑按钮——免得点进去被弹回来', () => {
    signIn([PERMISSION_CODES.dashboardView])
    expect(render().find('[data-test="card-edit"]').exists()).toBe(false)
  })

  /** 验证点击卡片区域触发 preview 事件。 */
  it('点卡片空白处等于预览', async () => {
    const wrapper = render()
    await wrapper.get('section').trigger('click')
    expect(wrapper.emitted('preview')).toHaveLength(1)
  })

  /** 验证忙碌状态下点击卡片不触发 preview 事件。 */
  it('忙碌时点卡片不发预览', async () => {
    const wrapper = mount(DashboardCard, {
      props: { dashboard: dashboard(), busy: true },
    })
    await wrapper.get('section').trigger('click')
    expect(wrapper.emitted('preview')).toBeUndefined()
  })
})

/** 验证更多操作菜单项的事件派发与权限过滤。 */
describe('⋯ 菜单', () => {
  const CASES = [
    ['编辑', 'edit'],
    ['创建副本', 'duplicate'],
    ['绑定自检', 'validate'],
    ['发布与分享', 'share'],
    ['另存为模板', 'save-as-template'],
    ['导出 JSON', 'export'],
    ['删除', 'delete'],
  ] as const

  for (const [label, event] of CASES) {
    /** 验证点击菜单项触发对应的卡片事件。 */
    it(`「${label}」发 ${event}`, async () => {
      const wrapper = render()
      await openMenu(wrapper)
      menuItem(label)?.click()
      await flushPromises()
      expect(wrapper.emitted(event)).toHaveLength(1)
      wrapper.unmount()
    })
  }

  /** 验证仅读权限下菜单仅保留自检与导出操作。 */
  it('只有读权限时菜单只剩自检与导出', async () => {
    signIn([PERMISSION_CODES.dashboardView])
    const wrapper = render()
    await openMenu(wrapper)
    const labels = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].map((item) => item.textContent?.trim())
    expect(labels).toEqual(['绑定自检', '导出 JSON'])
    wrapper.unmount()
  })

  /** 验证无任何可用权限时隐藏更多操作菜单按钮。 */
  it('一条动作都没有时连 ⋯ 按钮都不画', () => {
    signIn([])
    const wrapper = render()
    const trigger = wrapper
      .findAll('button')
      .find((button) => button.attributes('aria-haspopup') === 'menu')
    expect(trigger).toBeUndefined()
  })
})

/** 验证卡片内联重命名的进入、提交、取消与空值保护行为。 */
describe('内联重命名', () => {
  /**
   * 通过更多菜单触发卡片进入重命名编辑态。
   * @param wrapper 卡片组件包装器
   */
  async function startRename(wrapper: VueWrapper): Promise<void> {
    await openMenu(wrapper)
    menuItem('重命名')?.click()
    await flushPromises()
  }

  /** 验证进入重命名时输入框填充当前名称并具备无障碍标签。 */
  it('进重命名时输入框带着当前名字与可读名称', async () => {
    const wrapper = render()
    await startRename(wrapper)
    const field = wrapper.get<HTMLInputElement>('[data-test="inline-rename"]')
    expect(field.element.value).toBe('产线总览')
    expect(field.attributes('aria-label')).toBe('大屏名称')
    wrapper.unmount()
  })

  /** 验证按下 Enter 键提交新名称。 */
  it('Enter 提交新名字', async () => {
    const wrapper = render()
    await startRename(wrapper)
    const field = wrapper.get('[data-test="inline-rename"]')
    await field.setValue('新名字')
    await field.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('rename')).toEqual([['新名字']])
    wrapper.unmount()
  })

  /** 验证按下 Esc 键取消重命名且后续失焦不再提交。 */
  it('Esc 取消，且随后的失焦不许再提交一遍', async () => {
    const wrapper = render()
    await startRename(wrapper)
    const field = wrapper.get('[data-test="inline-rename"]')
    await field.setValue('新名字')
    await field.trigger('keyup', { key: 'Escape' })
    await field.trigger('blur')
    expect(wrapper.emitted('rename')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证输入框失焦时提交修改后的名称。 */
  it('失焦提交', async () => {
    const wrapper = render()
    await startRename(wrapper)
    const field = wrapper.get('[data-test="inline-rename"]')
    await field.setValue('另一个名字')
    await field.trigger('blur')
    expect(wrapper.emitted('rename')).toEqual([['另一个名字']])
    wrapper.unmount()
  })

  /** 验证名称空白或未修改时不派发重命名事件。 */
  it('名字没改或被清空时不发 rename', async () => {
    const wrapper = render()
    await startRename(wrapper)
    const field = wrapper.get('[data-test="inline-rename"]')
    await field.setValue('   ')
    await field.trigger('blur')
    expect(wrapper.emitted('rename')).toBeUndefined()
    wrapper.unmount()
  })
})

/** 验证设计尺寸比例角标的约简、直显与非法兜底规则。 */
describe('比例角标', () => {
  /** 验证标准尺寸约简为最简宽高比。 */
  it('把设计尺寸约成最简比例，1920×1080 显示 16:9', () => {
    const wrapper = render()

    expect(wrapper.get('[data-test="card-aspect"]').text()).toBe('16:9')
  })

  /** 验证超宽屏与竖屏尺寸均正确计算比例。 */
  it('带鱼屏与竖屏各自约对，不是恒显示 16:9', () => {
    const wide = render({ designWidth: 2560, designHeight: 1080 })
    const tall = render({ designWidth: 1080, designHeight: 1920 })

    expect(wide.get('[data-test="card-aspect"]').text()).toBe('64:27')
    expect(tall.get('[data-test="card-aspect"]').text()).toBe('9:16')
  })

  /** 验证非标准比例直接显示原始像素尺寸。 */
  it('非标怪比例直接显示像素尺寸而不是 640:331', () => {
    const custom = render({ designWidth: 1920, designHeight: 993 })

    expect(custom.get('[data-test="card-aspect"]').text()).toBe('1920×993')
  })

  /** 验证非法尺寸显示破折号占位符。 */
  it('尺寸非法时给破折号而不是算出 NaN', () => {
    const wrapper = render({ designWidth: 0, designHeight: 0 })

    expect(wrapper.get('[data-test="card-aspect"]').text()).toBe('—')
  })
})
