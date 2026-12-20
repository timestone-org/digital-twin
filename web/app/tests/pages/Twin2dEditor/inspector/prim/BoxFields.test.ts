/** @fileoverview 盒图元属性编辑契约测试，覆盖排布、外观、其它属性、基类联动与失焦提交行为。 */
import { normalizePrims } from '@dt/twin2d'
import type { Twin2dBoxPrim, Twin2dPrim } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import BoxFields from '@/pages/Twin2dEditor/components/inspector/prim/BoxFields.vue'

/**
 * 构造用于测试的盒图元数据。
 * @param over 覆盖默认字段的属性对象
 */
function boxPrim(over: Readonly<Record<string, unknown>> = {}): Twin2dBoxPrim {
  const one = normalizePrims([{ id: 'p1', kind: 'box', ...over }], 0)[0]
  if (one === undefined || one.kind !== 'box') throw new Error('样例盒没造出来')
  return one
}

/**
 * 挂载盒图元属性编辑组件。
 * @param modelValue 初始盒图元对象
 */
function mountFields(modelValue: Twin2dBoxPrim = boxPrim()) {
  return mount(BoxFields, { props: { modelValue } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 获取组件最近一次向外写回的盒图元。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dBoxPrim {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回盒')
  const one = events[events.length - 1]?.[0] as Twin2dPrim
  if (one.kind !== 'box') throw new Error('写回的不是盒')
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

/** 验证盒图元排布相关字段编辑契约。 */
describe('排布', () => {
  /** 验证排流选项变更可正确写回。 */
  it('排流三档写回', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'box-flow').vm.$emit('update:modelValue', 'col')

    expect(lastWrite(wrapper).layout.flow).toBe('col')
  })

  /** 验证交叉轴与主轴对齐方式可独立写回。 */
  it('两条对齐各写各的', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'box-align').vm.$emit('update:modelValue', 'center')
    expect(lastWrite(wrapper).layout.align).toBe('center')

    selectAt(wrapper, 'box-justify').vm.$emit('update:modelValue', 'between')
    expect(lastWrite(wrapper).layout.justify).toBe('between')
  })

  /** 验证非法下拉枚举值不会触发写回事件。 */
  it('认不出的档位一概不写回', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'box-flow').vm.$emit('update:modelValue', 'nope')
    selectAt(wrapper, 'box-align').vm.$emit('update:modelValue', 'nope')
    selectAt(wrapper, 'box-justify').vm.$emit('update:modelValue', 'nope')
    selectAt(wrapper, 'box-cursor').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证负间距输入会被钳制为非负值。 */
  it('间距不许为负', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="box-gap"]').setValue('-4')

    expect(lastWrite(wrapper).layout.gap).toBe(0)
  })

  /** 验证换行开关可切换并写回。 */
  it('换行是一个开关', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="box-wrap"] input').setValue(true)

    expect(lastWrite(wrapper).layout.wrap).toBe(true)
  })

  /** 验证四向内边距按上右下左顺序独立写回。 */
  it('四向内边距按上右下左各写各的', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="box-pad-1"]').setValue('6')

    expect(lastWrite(wrapper).layout.pad).toEqual([0, 6, 0, 0])
  })
})

/** 验证盒图元外观相关字段编辑契约。 */
describe('外观', () => {
  /** 验证新增填充会整表写回。 */
  it('填充表整份换', async () => {
    const wrapper = mountFields()

    await wrapper
      .find('[data-test="box-fills"] [data-test="fill-add"]')
      .trigger('click')

    expect(lastWrite(wrapper).fills).toHaveLength(1)
  })

  /** 验证边框宽度修改会写回边框配置。 */
  it('边框那一格写回边框', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="border-width"]').setValue('2')

    expect(lastWrite(wrapper).border.width).toBe(2)
  })

  /** 验证圆角形态变更会写回圆角配置。 */
  it('圆角那一格写回圆角', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'radius-form').vm.$emit('update:modelValue', 'pill')

    expect(lastWrite(wrapper).radius).toBe('pill')
  })

  /** 验证新增阴影会整表写回。 */
  it('阴影表整份换', async () => {
    const wrapper = mountFields()

    await wrapper
      .find('[data-test="box-shadows"] [data-test="shadow-add"]')
      .trigger('click')

    expect(lastWrite(wrapper).shadows).toHaveLength(1)
  })
})

/** 验证背板模糊、裁剪与光标属性编辑契约。 */
describe('其它', () => {
  /** 验证负背板模糊值会被钳制为零。 */
  it('背板模糊不许为负', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="box-blur"]').setValue('-2')

    expect(lastWrite(wrapper).backdropBlur).toBe(0)
  })

  /** 验证不透明填充搭配背板模糊时展示提示说明。 */
  it('填充不透且配了模糊时给一句说明', () => {
    const opaque = boxPrim({
      backdropBlur: 6,
      fills: [{ kind: 'solid', id: 'f1', color: 'red', opacity: 1 }],
    })

    expect(mountFields(opaque).text()).toContain('透得出东西')
    expect(mountFields().text()).not.toContain('透得出东西')
  })

  /** 验证裁剪开关可切换并写回。 */
  it('裁剪是一个开关', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="box-clip"] input').setValue(true)

    expect(lastWrite(wrapper).clip).toBe(true)
  })

  /** 验证光标样式选择可正确写回。 */
  it('光标三档写回', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'box-cursor').vm.$emit('update:modelValue', 'pointer')

    expect(lastWrite(wrapper).cursor).toBe('pointer')
  })
})

/** 验证基类字段合并与子树保留契约。 */
describe('基类与子树', () => {
  /** 验证修改基类字段时保留盒图元自身属性。 */
  it('基类那一段的改动连着盒自己的字段一起交出去', async () => {
    const wrapper = mountFields(boxPrim({ clip: true }))

    await wrapper.find('[data-test="base-z"]').setValue('3')

    const next = lastWrite(wrapper)
    expect(next.z).toBe(3)
    expect(next.clip).toBe(true)
  })

  /** 验证写回时原样保留子树且面板不提供子树编辑入口。 */
  it('子树原样带回，这一面上没有它的入口', async () => {
    const nested = boxPrim({ children: [{ id: 'c1', kind: 'txt' }] })
    const wrapper = mountFields(nested)

    await wrapper.find('[data-test="box-clip"] input').setValue(true)

    expect(lastWrite(wrapper).children).toHaveLength(1)
    expect(wrapper.find('[data-test="box-children"]').exists()).toBe(false)
  })
})

/** 验证编辑失焦事件的透传契约。 */
describe('合并撤销的出口', () => {
  /** 验证输入项失焦会向外发出一次 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="box-gap"]').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
