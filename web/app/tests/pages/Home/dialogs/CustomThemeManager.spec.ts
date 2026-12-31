/**
 * @fileoverview 自定义主题管理组件的列表展示、增删改事件、表单回填与提交收起时机契约测试。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { DEFAULT_THEME_ID, getTheme } from '@dt/tokens'
import type { ProjectThemePayload } from '@dt/contracts'

import CustomThemeManager from '@/pages/Home/components/CustomThemeManager.vue'

const DEFAULTS = getTheme(DEFAULT_THEME_ID).tokens // 内置默认主题色板

// 测试用自定义主题数据
const THEME: ProjectThemePayload = {
  id: 'c1',
  name: '园区蓝',
  mode: 'dark',
  tokens: { accent: { primary: '#00aaff' } },
}

/**
 * 挂载自定义主题管理组件。
 * @param themes 初始自定义主题列表
 */
function mountManager(themes: ProjectThemePayload[] = [THEME]) {
  return mount(CustomThemeManager, { props: { themes, busy: false } })
}

/**
 * 点击文本包含指定关键字的按钮。
 * @param wrapper 组件挂载包装器
 * @param label 按钮文本关键字
 */
async function clickText(
  wrapper: ReturnType<typeof mountManager>,
  label: string,
): Promise<void> {
  const hit = wrapper
    .findAll('button')
    .find((button) => button.text().includes(label))
  expect(hit, `没有文案含「${label}」的按钮`).toBeDefined()
  await hit?.trigger('click')
}

/** 验证主题列表展示与删除事件。 */
describe('列表', () => {
  /** 验证列表展示主题名称与明暗模式。 */
  it('列出已有主题的名字与明暗档', () => {
    const wrapper = mountManager()

    expect(wrapper.text()).toContain('园区蓝')
    expect(wrapper.text()).toContain('dark')
  })

  /** 验证无自定义主题时显示空态提示。 */
  it('一套都没有时给一句话，而不是留一片空白', () => {
    expect(mountManager([]).text()).toContain('暂无自定义主题')
  })

  /** 验证点击删除触发 delete 事件并携带目标主题。 */
  it('点删除把整条主题抛出去，由上层去问「这几张屏会换回默认配色」', async () => {
    const wrapper = mountManager()

    await wrapper.find('[aria-label="删除主题"]').trigger('click')

    expect(wrapper.emitted('delete')).toEqual([[THEME]])
  })
})

/** 验证新建主题表单交互与提交载荷。 */
describe('新建', () => {
  /** 验证点击新建主题打开表单与色值选择器。 */
  it('点新建主题会把表单打开', async () => {
    const wrapper = mountManager([])

    await clickText(wrapper, '新建主题')

    expect(wrapper.find('input[placeholder="主题名称"]').exists()).toBe(true)
    expect(wrapper.findAll('input[type="color"]')).toHaveLength(7)
  })

  /** 验证名称为空时无法提交创建。 */
  it('名字空着时创建键点不动', async () => {
    const wrapper = mountManager([])
    await clickText(wrapper, '新建主题')

    await clickText(wrapper, '创建')

    expect(wrapper.emitted('create')).toBeUndefined()
  })

  /** 验证创建时抛出仅包含受管色板字段的载荷。 */
  it('创建时抛 create，载荷只带登记过的那几色', async () => {
    const wrapper = mountManager([])
    await clickText(wrapper, '新建主题')
    await wrapper.find('input[placeholder="主题名称"]').setValue('  新配色  ')

    await clickText(wrapper, '创建')

    expect(wrapper.emitted('create')?.[0]?.[0]).toEqual({
      name: '新配色',
      mode: 'dark',
      tokens: {
        accent: {
          primary: DEFAULTS.accent.primary,
          secondary: DEFAULTS.accent.secondary,
        },
        surface: { base: DEFAULTS.surface.base },
        text: { primary: DEFAULTS.text.primary },
        state: {
          success: DEFAULTS.state.success,
          warning: DEFAULTS.state.warning,
          danger: DEFAULTS.state.danger,
        },
      },
    })
  })

  /** 验证取消新建会收起表单且不触发创建事件。 */
  it('点取消收起表单，不抛 create', async () => {
    const wrapper = mountManager([])
    await clickText(wrapper, '新建主题')

    await clickText(wrapper, '取消')

    expect(wrapper.find('input[placeholder="主题名称"]').exists()).toBe(false)
    expect(wrapper.emitted('create')).toBeUndefined()
  })
})

/** 验证编辑主题表单回填与保存载荷。 */
describe('编辑', () => {
  /** 验证编辑时按已有主题回填名称与主色。 */
  it('点编辑按已有主题回填名字与主色', async () => {
    const wrapper = mountManager()

    await wrapper.find('[aria-label="编辑主题"]').trigger('click')

    expect(
      wrapper.find<HTMLInputElement>('input[placeholder="主题名称"]').element
        .value,
    ).toBe('园区蓝')
    expect(
      wrapper.find<HTMLInputElement>('input[type="color"]').element.value,
    ).toBe('#00aaff')
  })

  /** 验证保存编辑触发 update 事件并携带主题标识。 */
  it('保存时抛 update，第一个参数是主题 id', async () => {
    const wrapper = mountManager()
    await wrapper.find('[aria-label="编辑主题"]').trigger('click')

    await clickText(wrapper, '保存')

    const emitted = wrapper.emitted('update')?.[0]
    expect(emitted?.[0]).toBe('c1')
    expect(emitted?.[1]).toMatchObject({
      name: '园区蓝',
      mode: 'dark',
      tokens: { accent: { primary: '#00aaff' } },
    })
  })

  /** 验证未覆盖的颜色字段使用默认色补齐。 */
  it('库里没覆盖过的项按内置默认色落库，而不是写空串', async () => {
    const wrapper = mountManager()
    await wrapper.find('[aria-label="编辑主题"]').trigger('click')

    await clickText(wrapper, '保存')

    expect(wrapper.emitted('update')?.[0]?.[1]).toMatchObject({
      tokens: { state: { danger: DEFAULTS.state.danger } },
    })
  })
})

/** 验证提交回执对表单收起时机的控制。 */
describe('提交后的收起时机', () => {
  /**
   * 提取最近一次 create 事件携带的完成回执。
   * @param wrapper 组件挂载包装器
   */
  function receipt(wrapper: ReturnType<typeof mountManager>) {
    const done =
      wrapper.emitted<[unknown, (ok: boolean) => void]>('create')?.[0]?.[1]
    if (done === undefined) throw new Error('create 没带回执')
    return done
  }

  /**
   * 打开新建表单并提交草稿主题。
   * @param wrapper 组件挂载包装器
   */
  async function submitNew(wrapper: ReturnType<typeof mountManager>) {
    await clickText(wrapper, '新建主题')
    await wrapper.find('input[placeholder="主题名称"]').setValue('草稿主题')
    await clickText(wrapper, '创建')
  }

  /** 验证提交失败回执保留表单与输入草稿。 */
  it('上层回报失败时表单留着，草稿名不丢', async () => {
    const wrapper = mountManager()
    await submitNew(wrapper)
    const done = receipt(wrapper)
    done(false)
    await wrapper.vm.$nextTick()
    const input = wrapper.find<HTMLInputElement>(
      'input[placeholder="主题名称"]',
    )
    expect(input.exists()).toBe(true)
    expect(input.element.value).toBe('草稿主题')
  })

  /** 验证提交成功回执后收起表单。 */
  it('上层回报成功才收起', async () => {
    const wrapper = mountManager()
    await submitNew(wrapper)
    expect(wrapper.find('input[placeholder="主题名称"]').exists()).toBe(true)
    const done = receipt(wrapper)
    done(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('input[placeholder="主题名称"]').exists()).toBe(false)
  })
})
