/**
 * @fileoverview 项目设置弹窗的表单预填、保存载荷、权限显隐与自定义主题事件转发契约测试。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { DtButton, DtModal } from '@dt/ui'
import type { ProjectThemePayload } from '@dt/contracts'

import type { ProjectSummary } from '@/api/dashboardWire'
import CustomThemeManager from '@/pages/Home/components/CustomThemeManager.vue'
import ProjectSettingsDialog from '@/pages/Home/components/ProjectSettingsDialog.vue'

// 测试用项目摘要数据
const PROJECT: ProjectSummary = {
  id: 'p1',
  name: 'A 园区',
  description: '园区能源',
  themeJson: { __base: 'dark-tech' },
  brandJson: { productName: '能源中心', logoUrl: 'https://x/logo.svg' },
  dashboardCount: 3,
  createdAt: '2026-08-01T00:00:00Z',
  updatedAt: '2026-08-01T00:00:00Z',
}

// 测试用自定义主题列表
const THEMES: ProjectThemePayload[] = [
  {
    id: 'c1',
    name: '园区蓝',
    mode: 'dark',
    tokens: { accent: { primary: '#0af' } },
  },
]

/**
 * 挂载项目设置弹窗组件。
 * @param overrides 需要覆盖的弹窗属性
 */
function mountDialog(overrides: Record<string, unknown> = {}) {
  return mount(ProjectSettingsDialog, {
    props: {
      open: false,
      project: PROJECT,
      canUpdate: true,
      canDelete: true,
      canManageTheme: true,
      customThemes: THEMES,
      loading: false,
      themeBusy: false,
      ...overrides,
    },
    global: { stubs: { Teleport: true } },
  })
}

/**
 * 点击文本包含指定关键字的按钮。
 * @param wrapper 组件挂载包装器
 * @param label 按钮文本关键字
 */
async function clickText(
  wrapper: ReturnType<typeof mountDialog>,
  label: string,
): Promise<void> {
  const hit = wrapper
    .findAll('button')
    .find((button) => button.text().includes(label))
  expect(hit, `没有文案含「${label}」的按钮`).toBeDefined()
  await hit?.trigger('click')
}

/** 验证打开弹窗时的项目字段预填。 */
describe('预填', () => {
  /** 验证打开时按项目数据预填名称、描述与品牌信息。 */
  it('打开时按项目填名称、描述与品牌', async () => {
    const wrapper = mountDialog()

    await wrapper.setProps({ open: true })

    expect(wrapper.findAll('input')[0]?.element.value).toBe('A 园区')
    expect(wrapper.find('textarea').element.value).toBe('园区能源')
    await clickText(wrapper, '品牌')
    expect(wrapper.text()).toContain('产品名称')
  })
})

/** 验证项目设置保存载荷与名称校验。 */
describe('保存', () => {
  /** 验证保存时排除留空的品牌字段。 */
  it('品牌里留空的项不写进 blob，避免把平台默认盖成空', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })

    await clickText(wrapper, '保存设置')

    expect(wrapper.emitted('save')?.[0]?.[0]).toEqual({
      name: 'A 园区',
      description: '园区能源',
      themeJson: { __base: 'dark-tech' },
      brandJson: { productName: '能源中心', logoUrl: 'https://x/logo.svg' },
    })
  })

  /** 验证使用内置默认主题时主题配置为空对象。 */
  it('项目默认主题选回内置默认时 themeJson 是空对象', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({
      open: true,
      project: { ...PROJECT, themeJson: {} },
    })

    await clickText(wrapper, '保存设置')

    expect(wrapper.emitted('save')?.[0]?.[0]).toMatchObject({ themeJson: {} })
  })

  /** 验证项目名称为空时禁止触发保存事件。 */
  it('名字清空后点不出 save', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await wrapper.findAll('input')[0]?.setValue('   ')

    await clickText(wrapper, '保存设置')

    expect(wrapper.emitted('save')).toBeUndefined()
  })
})

/** 验证编辑、删除与主题管理权限位对界面的控制。 */
describe('三个权限位', () => {
  /** 验证无更新权限时隐藏保存按钮。 */
  it('没有改项目的码时不给保存键', async () => {
    const wrapper = mountDialog({ canUpdate: false })
    await wrapper.setProps({ open: true })

    expect(wrapper.text()).not.toContain('保存设置')
  })

  /** 验证无删除权限时隐藏危险操作区。 */
  it('没有删项目的码时整块危险区都不渲染', async () => {
    const wrapper = mountDialog({ canDelete: false })
    await wrapper.setProps({ open: true })

    expect(wrapper.text()).not.toContain('删除项目')
  })

  /** 验证具备删除权限时点击删除触发请求删除事件。 */
  it('有删项目的码时点删除抛 request-delete', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })

    await clickText(wrapper, '删除项目')

    expect(wrapper.emitted('request-delete')).toHaveLength(1)
  })

  /** 验证无主题管理权限时隐藏自定义主题管理入口。 */
  it('没有管主题的码时不渲染自定义主题管理', async () => {
    const wrapper = mountDialog({ canManageTheme: false })
    await wrapper.setProps({ open: true })
    await clickText(wrapper, '主题')

    expect(wrapper.text()).not.toContain('新建主题')
  })
})

/** 验证自定义主题展示与子组件事件转发。 */
describe('自定义主题', () => {
  /** 验证展示已有主题并转发删除事件。 */
  it('列出已有主题，并把删除原样转给父页面', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await clickText(wrapper, '主题')

    expect(wrapper.text()).toContain('园区蓝')
    await wrapper.find('[aria-label="删除主题"]').trigger('click')

    expect(wrapper.emitted('delete-theme')?.[0]?.[0]).toMatchObject({
      id: 'c1',
    })
  })

  /** 验证将创建主题事件及回执原样转发给父级。 */
  it('把管理器的 create 连同回执原样转成 create-theme', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    const input = { name: '新配色', mode: 'dark', tokens: {} }

    /** 空操作完成回执。 */
    const done = (): void => undefined

    wrapper.getComponent(CustomThemeManager).vm.$emit('create', input, done)

    expect(wrapper.emitted('create-theme')).toEqual([[input, done]])
  })

  /** 验证将更新主题事件及标识和回执原样转发给父级。 */
  it('把管理器的 update 连着主题 id 一起转成 update-theme', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    const patch = { name: '改过的' }

    /** 空操作完成回执。 */
    const done = (): void => undefined

    wrapper
      .getComponent(CustomThemeManager)
      .vm.$emit('update', 'c1', patch, done)

    expect(wrapper.emitted('update-theme')).toEqual([['c1', patch, done]])
  })
})

/** 验证弹窗提交期关闭保护与按钮语义色。 */
describe('提交保护与页脚按钮', () => {
  /** 验证页脚关闭按钮采用中性语义色。 */
  it('页脚关闭按钮使用中性语义色', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })

    const closeButton = wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text().trim() === '关闭')

    expect(closeButton).toBeDefined()
    expect(closeButton?.props('intent')).toBe('neutral')
  })

  /** 验证加载态下禁用删除项目并阻止弹窗关闭及脏守卫弹出。 */
  it('loading 时禁用删除并阻止关闭与脏守卫', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await wrapper.findAll('input')[0]?.setValue('改后的园区')
    await wrapper.setProps({ loading: true })

    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('preventClose')).toBe(true)

    await wrapper.get('.dt-modal__backdrop').trigger('click')
    await wrapper.get('.dt-modal').trigger('keydown', { key: 'Escape' })
    await wrapper.get('button[aria-label="关闭"]').trigger('click')

    expect(wrapper.find('.dt-modal__guard').exists()).toBe(false)
    expect(wrapper.emitted('update:open')).toBeUndefined()

    const deleteButton = wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text().includes('删除项目'))
    expect(deleteButton?.props('disabled')).toBe(true)

    await clickText(wrapper, '删除项目')
    expect(wrapper.emitted('request-delete')).toBeUndefined()
  })
})
