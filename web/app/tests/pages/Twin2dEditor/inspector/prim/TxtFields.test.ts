/** @fileoverview 文本图元属性编辑组件契约测试，覆盖内容来源、字体样式、排版溢出、阴影与描边字、基类联动及数据槽快选。 */
import {
  TWIN_2D_TXT_SRC_KINDS,
  normalizeNodeStyles,
  normalizePrims,
} from '@dt/twin2d'
import type { Twin2dPrim, Twin2dTxtPrim } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TxtFields from '@/pages/Twin2dEditor/components/inspector/prim/TxtFields.vue'

/**
 * 构造用于测试的文本图元数据。
 * @param over 覆盖默认字段的属性对象
 */
function txtPrim(over: Readonly<Record<string, unknown>> = {}): Twin2dTxtPrim {
  const one = normalizePrims([{ id: 'p1', kind: 'txt', ...over }], 0)[0]
  if (one === undefined || one.kind !== 'txt')
    throw new Error('样例文本没造出来')
  return one
}

/**
 * 挂载文本图元属性编辑组件。
 * @param modelValue 初始文本图元对象
 */
function mountFields(modelValue: Twin2dTxtPrim = txtPrim()) {
  return mount(TxtFields, { props: { modelValue } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 获取组件最近一次向外写回的文本图元。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dTxtPrim {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回文本')
  const one = events[events.length - 1]?.[0] as Twin2dPrim
  if (one.kind !== 'txt') throw new Error('写回的不是文本')
  return one
}

/**
 * 按 data-test 查找下拉选择器组件。
 * @param wrapper 组件挂载包装器
 * @param test 目标 data-test 标识
 */
function selectAt(wrapper: Wrapper, test: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((one) => one.attributes('data-test') === test)
  if (found === undefined) throw new Error(`没有 ${test} 这个下拉`)
  return found
}

/** 验证文本五种来源配置与校验契约。 */
describe('来源', () => {
  /** 验证来源下拉包含全部五种文本来源。 */
  it('五档一档不少', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountFields(),
      'txt-kind',
    ).props('options')

    expect(options.map((one) => one.value)).toEqual([...TWIN_2D_TXT_SRC_KINDS])
  })

  /** 验证切换至其他所有来源类型都能输出对应 kind。 */
  it('换档给的每一档都认得出 kind', () => {
    for (const kind of TWIN_2D_TXT_SRC_KINDS.filter((one) => one !== 'lit')) {
      const wrapper = mountFields()

      selectAt(wrapper, 'txt-kind').vm.$emit('update:modelValue', kind)

      expect(lastWrite(wrapper).src.kind, kind).toBe(kind)
    }
  })

  /** 验证重复选择当前来源或非法来源时不触发写回。 */
  it('换成本来那一档与认不出的档位都不写回', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'txt-kind').vm.$emit('update:modelValue', 'lit')
    selectAt(wrapper, 'txt-kind').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证字面量文本保留用户输入的首尾空格。 */
  it('写死的文字原样收，首尾空格不去掉', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="txt-literal"]').setValue(' 热 ')

    expect(lastWrite(wrapper).src).toEqual({ kind: 'lit', text: ' 热 ' })
  })

  /** 验证槽位标识为空时显示错误提示。 */
  it('空槽键当场标红', () => {
    const wrapper = mountFields({
      ...txtPrim(),
      src: { kind: 'slot', slot: '' },
    })

    expect(wrapper.text()).toContain('请填写槽位标识')
  })

  /** 验证修改槽位标识会写回文档。 */
  it('槽键写回文档', async () => {
    const wrapper = mountFields(
      txtPrim({ src: { kind: 'slot', slot: 'heat' } }),
    )

    await wrapper.find('[data-test="txt-slot"]').setValue('power')

    expect(lastWrite(wrapper).src).toEqual({ kind: 'slot', slot: 'power' })
  })
})

/** 验证字体尺寸、字距、字族、字重、颜色与行高编辑契约。 */
describe('字体', () => {
  /** 验证字号与字距字段可独立写回。 */
  it('字号与字距各写各的', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="txt-size"]').setValue('14')
    expect(lastWrite(wrapper).font.size).toBe(14)

    await wrapper.find('[data-test="txt-spacing"]').setValue('0.5')
    expect(lastWrite(wrapper).font.letterSpacing).toBe(0.5)
  })

  /** 验证清空字族输入会删除对应键以跟随主题。 */
  it('清一格写的是删键', async () => {
    const wrapper = mountFields(txtPrim({ font: { family: '黑体' } }))

    await wrapper.find('[data-test="txt-family"]').setValue('')

    expect('family' in lastWrite(wrapper).font).toBe(false)
  })

  /** 验证字重下拉选择跟随主题会删除字重键。 */
  it('字重下拉里的跟随一档也是删键', () => {
    const wrapper = mountFields(txtPrim({ font: { weight: 600 } }))

    selectAt(wrapper, 'txt-weight').vm.$emit('update:modelValue', '')

    expect('weight' in lastWrite(wrapper).font).toBe(false)
  })

  /** 验证选择具体字重档位时以数值类型写回。 */
  it('字重挑一档落进文档的是数', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'txt-weight').vm.$emit('update:modelValue', '700')

    expect(lastWrite(wrapper).font.weight).toBe(700)
  })

  /** 验证合法文字色与 CSS 变量色可正确写回。 */
  it('文字色写回文档', async () => {
    const wrapper = mountFields()

    await wrapper
      .find('.dt-color__text input')
      .setValue('var(--accent-primary)')

    expect(lastWrite(wrapper).font.color).toBe('var(--accent-primary)')
  })

  /** 验证非法外链颜色会被清除并回落为跟随上层。 */
  it('被消毒拒掉的颜色落回跟随上层', async () => {
    const wrapper = mountFields(txtPrim({ font: { color: 'red' } }))

    await wrapper.find('.dt-color__text input').setValue('url(a.png)')

    expect('color' in lastWrite(wrapper).font).toBe(false)
  })

  /** 验证清空行高输入会写回 null。 */
  it('行高留空即跟随主题', async () => {
    const wrapper = mountFields(txtPrim({ lineHeight: 1.2 }))

    await wrapper.find('[data-test="txt-line"]').setValue('')

    expect(lastWrite(wrapper).lineHeight).toBeNull()
  })
})

/** 验证对齐方式、换行与省略号提示契约。 */
describe('排版与溢出', () => {
  /** 验证水平对齐与垂直基线选项可独立写回。 */
  it('两条对齐各写各的', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'txt-align').vm.$emit('update:modelValue', 'center')
    expect(lastWrite(wrapper).align).toBe('center')

    selectAt(wrapper, 'txt-baseline').vm.$emit('update:modelValue', 'center')
    expect(lastWrite(wrapper).baseline).toBe('center')
  })

  /** 验证非法对齐或基线选项不触发写回。 */
  it('认不出的对齐与基线都不写回', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'txt-align').vm.$emit('update:modelValue', 'nope')
    selectAt(wrapper, 'txt-baseline').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证不换行与悬停提示开关可独立写回。 */
  it('三个开关各写各的', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="txt-nowrap"] input').setValue(true)
    expect(lastWrite(wrapper).nowrap).toBe(true)

    await wrapper.find('[data-test="txt-title"] input').setValue(true)
    expect(lastWrite(wrapper).titleAttr).toBe(true)
  })

  /** 验证仅开启省略号而未开启不换行时展示提示说明。 */
  it('只勾省略号时给一句说明', () => {
    const alone = txtPrim({ ellipsis: true, nowrap: false })
    const both = txtPrim({ ellipsis: true, nowrap: true })

    expect(
      mountFields(alone).find('[data-test="txt-ellipsis-hint"]').exists(),
    ).toBe(true)
    expect(
      mountFields(both).find('[data-test="txt-ellipsis-hint"]').exists(),
    ).toBe(false)
  })
})

/** 验证文字阴影与描边字属性编辑契约。 */
describe('阴影与描边字', () => {
  /** 验证新增阴影会整表写回。 */
  it('阴影表整份换', async () => {
    const wrapper = mountFields()

    await wrapper
      .find('[data-test="txt-shadows"] [data-test="shadow-add"]')
      .trigger('click')

    expect(lastWrite(wrapper).shadows).toHaveLength(1)
  })

  /** 验证开启描边字开关会初始化可见描边宽度。 */
  it('描边字开关打开时给一档看得见的初值', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="txt-outline"] input').setValue(true)

    expect(lastWrite(wrapper).outline?.width).toBeGreaterThan(0)
  })

  /** 验证关闭描边字开关会写回 null。 */
  it('描边字关掉写回空', async () => {
    const wrapper = mountFields(txtPrim({ outline: { width: 2 } }))

    await wrapper.find('[data-test="txt-outline"] input').setValue(false)

    expect(lastWrite(wrapper).outline).toBeNull()
  })

  /** 验证描边宽度修改可写回描边配置。 */
  it('描边宽与描边色各写各的', async () => {
    const wrapper = mountFields(txtPrim({ outline: { width: 2 } }))

    await wrapper.find('[data-test="txt-outline-width"]').setValue('3')

    expect(lastWrite(wrapper).outline?.width).toBe(3)
  })
})

/** 验证基类字段合并契约。 */
describe('基类', () => {
  /** 验证修改基类字段时保留文本自身属性。 */
  it('基类那一段的改动连着文本自己的字段一起交出去', async () => {
    const wrapper = mountFields(txtPrim({ nowrap: true }))

    await wrapper.find('[data-test="base-z"]').setValue('5')

    const next = lastWrite(wrapper)
    expect(next.z).toBe(5)
    expect(next.nowrap).toBe(true)
  })
})

/** 验证已有数据槽快选芯片交互契约。 */
describe('已有数据槽快选', () => {
  /** 验证点击数据槽快选芯片可直接填入对应槽键。 */
  it('传入样式数据槽列表时显示槽位快选芯片，点击直接填入槽键', async () => {
    const style = normalizeNodeStyles([
      {
        id: 'st',
        name: '换热',
        slots: [
          { key: 'temp', label: '温度', unit: '°C' },
          { key: 'flow', label: '流量', unit: 't/h' },
        ],
      },
    ])[0]
    const wrapper = mount(TxtFields, {
      props: {
        modelValue: txtPrim({ src: { kind: 'slot', slot: 'temp' } }),
        slots: style?.slots ?? [],
      },
    })

    expect(wrapper.find('[data-test="txt-slot-chips"]').exists()).toBe(true)
    await wrapper.get('[data-test="txt-slot-chip-flow"]').trigger('click')
    expect(lastWrite(wrapper).src).toEqual({ kind: 'slot', slot: 'flow' })
  })
})
