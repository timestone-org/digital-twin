/** @fileoverview 部件详情配置表单的标题、模型预览、风格与字段列表交互测试。 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinPart, TwinPartDetail } from '@dt/twin-config'
import {
  DtColorInput,
  DtInput,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import PartDetailFields from '@/pages/TwinEditor/components/fields/PartDetailFields.vue'
import PanelFieldList from '@/pages/TwinEditor/components/fields/PanelFieldList.vue'
import { TWIN_PREVIEW_INTENT } from '@/pages/TwinEditor/scripts/previewIntent'

/**
 * 构造测试用部件配置对象。
 * @param over 部件字段覆盖项
 */
function partOf(over: Record<string, unknown> = {}): TwinPart {
  const part = normalizeTwinConfig({
    parts: [{ id: 'p1', name: '冷水机组', ...over }],
  }).parts[0]
  if (part === undefined) throw new Error('造不出部件')
  return part
}

/**
 * 挂载部件详情配置组件。
 * @param over 部件字段覆盖项
 * @param rowOffset 字段行号偏移量
 */
function render(over: Record<string, unknown> = {}, rowOffset = 0) {
  return mount(PartDetailFields, { props: { part: partOf(over), rowOffset } })
}

/** 部件详情配置测试挂载包装类型。 */
type Wrapper = ReturnType<typeof render>

/**
 * 读取最近一次写回的详情配置。
 * @param wrapper 组件挂载包装
 */
function lastDetail(wrapper: Wrapper): TwinPartDetail {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回详情')
  return events[events.length - 1]?.[0] as TwinPartDetail
}

/**
 * 查找数据卡片风格下拉组件。
 * @param wrapper 组件挂载包装
 */
function variantSelect(wrapper: Wrapper) {
  const found = wrapper.findComponent(DtSelect)
  if (!found.exists()) throw new Error('没有风格下拉')
  return found
}

/**
 * 按可见文本查找开关按钮。
 * @param wrapper 组件挂载包装
 * @param text 开关文案关键字
 */
function switchByText(wrapper: Wrapper, text: string) {
  const found = wrapper
    .findAll('button[role="switch"]')
    .find((item) => item.text().includes(text))
  if (found === undefined) throw new Error(`没有「${text}」这个开关`)
  return found
}

/** 验证标题占位说明与卡片风格配置。 */
describe('标题与风格', () => {
  /** 验证标题留空时提示默认使用部件名。 */
  it('标题留空时把「会用部件名」写出来', () => {
    expect(render().text()).toContain('冷水机组')
  })

  /** 验证切换风格仅更新风格字段。 */
  it('改风格只动 variant', () => {
    const wrapper = render({ detail: { accent: '--state-danger' } })

    variantSelect(wrapper).vm.$emit('update:modelValue', 'hud')

    expect(lastDetail(wrapper)).toMatchObject({
      variant: 'hud',
      accent: '--state-danger',
    })
  })

  /** 验证未知风格值不触发写回。 */
  it('认不出的风格一个字都不写', () => {
    const wrapper = render()

    variantSelect(wrapper).vm.$emit('update:modelValue', '???')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证详情弹窗内的模型预览与视角配置。 */
describe('弹窗里那块 3D', () => {
  /** 验证可触发独立部件视角编辑事件。 */
  it('一键打开独立部件视角编辑，不要求先调整主视口', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="part-detail-edit-view"]').trigger('click')

    expect(wrapper.emitted('editView')).toEqual([[]])
    expect(wrapper.text()).not.toContain('在主视口')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证清除视角仅清空详情取景并保留其他配置。 */
  it('恢复默认视角只清除详情取景，保留读数和弹窗尺寸', async () => {
    const wrapper = render({
      detail: {
        view: { position: [10, 2, 3], target: [10, 0, 0], fov: 50 },
        fields: [{ key: 'temp', label: '温度' }],
        width: 900,
      },
    })

    await wrapper.get('[data-test="part-detail-clear-view"]').trigger('click')

    expect(lastDetail(wrapper)).toMatchObject({
      view: null,
      width: 900,
      fields: [{ key: 'temp', label: '温度' }],
    })
  })

  /** 验证隐藏模型时同步隐藏视角操作按钮。 */
  it('隐藏模型时收起视角配置', () => {
    const wrapper = render({ detail: { showModel: false } })

    expect(wrapper.find('[data-test="part-detail-edit-view"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="part-detail-clear-view"]').exists()).toBe(
      false,
    )
  })

  /** 验证显示模型默认开启且自转默认关闭。 */
  it('缺省画模型、自转默认关闭', () => {
    const wrapper = render()

    expect(
      switchByText(wrapper, '显示部件模型').attributes('aria-checked'),
    ).toBe('true')
    expect(switchByText(wrapper, '模型自转').attributes('aria-checked')).toBe(
      'false',
    )
  })

  /** 验证关闭模型显示后隐藏自转与高度项。 */
  it('关掉「画模型」后自转与高度一并收起', () => {
    const wrapper = render({ detail: { showModel: false } })

    expect(wrapper.text()).not.toContain('模型自转')
    expect(wrapper.text()).not.toContain('模型区高度')
  })

  /** 验证关闭模型显示仅更新对应字段。 */
  it('关掉「画模型」只动这一个字段', async () => {
    const wrapper = render({ detail: { autoRotate: false } })

    await switchByText(wrapper, '显示部件模型').trigger('click')

    expect(lastDetail(wrapper)).toMatchObject({
      showModel: false,
      autoRotate: false,
    })
  })

  /** 验证弹窗宽度与模型高度配置项均已展示。 */
  it('宽度与高度都配得动', () => {
    const wrapper = render({ detail: { width: 900, modelHeight: 400 } })

    expect(wrapper.text()).toContain('弹窗宽度')
    expect(wrapper.text()).toContain('模型区高度')
  })
})

/** 验证详情字段列表与表单事件写回。 */
describe('字段', () => {
  /** 验证字段列表使用部件语义与行号说明。 */
  it('用的就是信息牌那一份字段列表，措辞换成「部件」', () => {
    const wrapper = render()

    expect(wrapper.getComponent(PanelFieldList).props('owner')).toBe('部件')
    expect(wrapper.text()).toContain('字段序号对应数据绑定中的行号')
  })

  /** 验证字段行号按传入偏移量累加显示。 */
  it('行号从传进来的偏移接着数', () => {
    const wrapper = render(
      { detail: { fields: [{ key: 'temp', label: '温度' }] } },
      4,
    )

    expect(wrapper.text()).toContain('第 5 行')
  })

  /** 验证更新字段仅写回详情对象。 */
  it('改字段只写 detail，点击动作一个字不动', () => {
    const wrapper = render({ click: { near: 'detail' } })

    wrapper.getComponent(PanelFieldList).vm.$emit('update:fields', [])

    expect(lastDetail(wrapper).fields).toEqual([])
    expect(wrapper.emitted('update:modelValue')).toHaveLength(1)
  })

  /** 验证无字段时展示部件空状态文案。 */
  it('未配置字段时显示部件空状态', () => {
    expect(render().text()).toContain('尚未配置部件字段')
  })

  /** 验证各类控件变更与聚焦意图均按契约写回。 */
  it('聚焦、输入、颜色、外观来源、开关与数值边界均写回 detail', async () => {
    const onIntent = vi.fn()
    const panels = normalizeTwinConfig({
      panels: [{ id: 'pan-1', name: '主信息牌' }],
    }).panels
    const wrapper = mount(PartDetailFields, {
      props: { part: partOf({ parentId: 'root' }), rowOffset: 0, panels },
      global: { provide: { [TWIN_PREVIEW_INTENT as symbol]: onIntent } },
    })

    await wrapper.find('div').trigger('focusin')
    expect(onIntent).toHaveBeenCalledWith('detail')

    const inputs = wrapper.findAllComponents(DtInput)
    inputs[0]?.vm.$emit('update:modelValue', '自定义标题')
    inputs[1]?.vm.$emit('update:modelValue', '副标题')

    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 'pan-1')
    wrapper.getComponent(DtColorInput).vm.$emit('update:modelValue', '#22cc88')

    const switches = wrapper.findAllComponents(DtSwitch)
    for (const sw of switches) {
      sw.vm.$emit('update:modelValue', true)
    }

    const nums = wrapper.findAllComponents(DtNumberInput)
    for (const num of nums) {
      num.vm.$emit('update:modelValue', 2)
      num.vm.$emit('update:modelValue', null)
    }

    expect((wrapper.emitted('update:modelValue') ?? []).length).toBeGreaterThan(
      10,
    )
    expect(wrapper.text()).toContain('沿用上级弹窗的尺寸')
  })
})
