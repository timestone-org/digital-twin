/**
 * @fileoverview 验证大屏级外观设置面板的字段编辑、主题背景切换、网格吸附配置与全量卡片外观透传。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { DtNumberInput, DtSelect } from '@dt/ui'
import { listThemes } from '@dt/tokens'

import CardStyleFields from '@/components/chrome/CardStyleFields.vue'
import ChromePanel from '@/pages/DashboardEditor/components/ChromePanel.vue'

/**
 * 挂载大屏级外观面板测试实例。
 * @param themeJson 初始主题配置对象
 */
function mountPanel(themeJson: Record<string, unknown> = {}) {
  return mount(ChromePanel, {
    props: {
      draft: {
        name: '一号屏',
        description: null,
        designWidth: 1920,
        designHeight: 1080,
        chromeJson: { card: { showTitle: false } },
        themeJson,
      },
      snap: { mode: 'grid', step: 8, enabled: true, guides: true },
      grid: { cols: 24, rows: 14, marginX: 16, marginY: 16 },
      nodes: [],
      getManifest: () => undefined,
    },
  })
}

/** 验证大屏级外观设置面板的输入域与配置交互。 */
describe('大屏级外观面板', () => {
  /** 验证设计宽高输入范围与服务端约束一致。 */
  it('设计宽高的取值域与服务端一致', () => {
    const wrapper = mountPanel()
    const inputs = wrapper
      .findAllComponents(DtNumberInput)
      .filter((one) =>
        ['设计宽度', '设计高度'].includes(String(one.props('label'))),
      )

    expect(inputs).toHaveLength(2)
    for (const input of inputs) {
      expect(input.props('range')).toEqual({ min: 320, max: 20000 })
    }
    wrapper.unmount()
  })

  /** 验证编辑名称、说明与设计尺寸时上抛对应字段事件。 */
  it('编辑名称、说明、设计尺寸时写入对应页面字段', async () => {
    const wrapper = mountPanel()
    await wrapper.get('[data-test="chrome-name"]').setValue('园区看板')
    await wrapper.get('[data-test="chrome-description"]').setValue('运行指标')
    await wrapper.get('[data-test="chrome-design-width"]').setValue('2560')
    await wrapper.get('[data-test="chrome-design-height"]').setValue('1440')
    expect(wrapper.emitted('set-field')).toEqual([
      ['name', '园区看板'],
      ['description', '运行指标'],
      ['designWidth', 2560],
      ['designHeight', 1440],
    ])
    wrapper.unmount()
  })

  /** 验证切换吸附开关、栅格参数与像素步进上抛对应更新。 */
  it('切换吸附开关、编辑栅格和像素步进会更新相应设置', async () => {
    const wrapper = mountPanel()
    await wrapper.get('[data-test="chrome-snap-enabled"]').trigger('click')
    await wrapper.get('[data-test="chrome-snap-guides"]').trigger('click')
    await wrapper.get('[data-test="chrome-grid-cols"]').setValue('16')
    await wrapper.get('[data-test="chrome-grid-rows"]').setValue('18')
    await wrapper.get('[data-test="chrome-grid-margin"]').setValue('8')
    await wrapper
      .get('[data-test="chrome-snap-mode"]')
      .findAll('button')[1]
      ?.trigger('click')
    expect(wrapper.emitted('set-grid')).toEqual([
      [{ cols: 16 }],
      [{ rows: 18 }],
      [{ marginX: 8, marginY: 8 }],
    ])
    await wrapper.setProps({
      snap: { enabled: true, guides: true, step: 8, mode: 'px' },
    })
    const step = wrapper
      .findAllComponents(DtSelect)
      .find((entry) => entry.props('label') === '步进')
    step?.vm.$emit('update:modelValue', '16')
    expect(wrapper.emitted('set-snap')).toEqual([
      [{ enabled: false }],
      [{ guides: false }],
      [{ mode: 'px' }],
      [{ step: 16 }],
    ])
    wrapper.unmount()
  })

  /** 验证主题默认值为跟随系统并列出全部内置主题。 */
  it('主题缺省显示跟随系统，选项包含全部内置主题', () => {
    const wrapper = mountPanel()
    const select = wrapper.getComponent(DtSelect)

    expect(select.props('label')).toBe('大屏主题')
    expect(select.props('modelValue')).toBe('')
    expect(select.props('options')).toEqual([
      { value: '', label: '跟随系统' },
      ...listThemes().map((theme) => ({ value: theme.id, label: theme.name })),
    ])
    expect(select.text()).toContain('跟随系统')
    wrapper.unmount()
  })

  /** 验证主题与画布背景处于同组且吸附开关具备无障碍名称。 */
  it('大屏主题及画布背景同组，吸附开关具有名称', () => {
    const wrapper = mountPanel()
    const group = wrapper
      .get('[data-test="chrome-theme"]')
      .element.closest('.dt-config-grid')
    expect(
      group?.contains(wrapper.get('[data-test="chrome-background"]').element),
    ).toBe(true)
    expect(
      wrapper.get('[data-test="chrome-snap-enabled"]').attributes('aria-label'),
    ).toBe('启用吸附')
    wrapper.unmount()
  })

  /** 验证网格参数区域采用自适应列宽布局。 */
  it('网格参数按可用宽度排布，不强制三列挤压数值输入', () => {
    const wrapper = mountPanel()
    const fields = wrapper.get('[data-test="chrome-grid-fields"]')
    expect(fields.classes()).toContain(
      '[grid-template-columns:repeat(auto-fit,minmax(min(100%,8rem),1fr))]',
    )
    expect(fields.findAll('.dt-number')).toHaveLength(3)
    wrapper.unmount()
  })

  /** 验证选择主题与恢复跟随系统分别抛出标识与空值。 */
  it('主题选择与恢复跟随系统分别抛预设 id 和 null', () => {
    const wrapper = mountPanel({ __base: 'light' })
    const select = wrapper.getComponent(DtSelect)
    expect(select.props('modelValue')).toBe('light')

    select.vm.$emit('update:modelValue', 'dark-tech')
    select.vm.$emit('update:modelValue', '')

    expect(wrapper.emitted('set-theme')).toEqual([['dark-tech'], [null]])
    wrapper.unmount()
  })

  /** 验证设置和清除画布背景仅更新主题袋中的背景键。 */
  it('设置和清除画布背景只修改主题袋中的底纹', () => {
    const theme = { __base: 'cockpit-glass', branding: 'demo' }
    const wrapper = mountPanel({ ...theme, __background: 'solid' })
    const select = wrapper
      .findAllComponents(DtSelect)
      .find((control) => control.props('label') === '画布背景')
    expect(select?.props('modelValue')).toBe('solid')
    select?.vm.$emit('update:modelValue', 'mesh-dots')
    select?.vm.$emit('update:modelValue', '')
    expect(wrapper.emitted('set-theme-json')).toEqual([
      [{ ...theme, __background: 'mesh-dots' }],
      [theme],
    ])
    wrapper.unmount()
  })

  /** 验证未登记主题回退显示为跟随系统。 */
  it('未登记的主题回落为跟随系统', () => {
    const wrapper = mountPanel({ __base: 'retired-theme' })
    expect(wrapper.getComponent(DtSelect).props('modelValue')).toBe('')
    wrapper.unmount()
  })

  /** 验证大屏级卡片外观面板不传入模块级禁用上下文。 */
  it('不传模块级适配输入——即使缺省里关了显示标题也不禁任何组', () => {
    const fields = mountPanel().getComponent(CardStyleFields)

    expect(fields.props('context')).toBeUndefined()
    expect(fields.find('[data-test^="card-group-off-"]').exists()).toBe(false)
  })

  /** 验证大屏默认卡片外观对象原样传入字段组组件。 */
  it('缺省袋原样喂给外观字段组', () => {
    const fields = mountPanel().getComponent(CardStyleFields)

    expect(fields.props('modelValue')).toEqual({ showTitle: false })
  })
})
