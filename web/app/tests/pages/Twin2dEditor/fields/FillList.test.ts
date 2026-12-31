/** @fileoverview FillList 多层填充列表组件单元测试，验证五档画法切换、各档取值、图片引用校验、色标与增删排序契约。 */
import type { DtSelectOption } from '@dt/contracts'
import { TWIN_2D_BACKGROUND_FITS, TWIN_2D_FILL_KINDS } from '@dt/twin2d'
import type { Twin2dFill } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import FillList from '@/pages/Twin2dEditor/components/fields/FillList.vue'

// 示例纯色填充项
const SOLID: Twin2dFill = {
  kind: 'solid',
  id: 'f1',
  color: 'currentColor',
  opacity: 1,
}

// 示例线性渐变填充项
const LINEAR: Twin2dFill = {
  kind: 'linear',
  id: 'f1',
  angle: 180,
  stops: [
    { id: 'st1', color: 'red', at: 0 },
    { id: 'st2', color: 'transparent', at: 1 },
  ],
  opacity: 1,
}

// 示例图片填充项
const IMAGE: Twin2dFill = {
  kind: 'image',
  id: 'f1',
  ref: '',
  fit: 'cover',
  opacity: 1,
}

/**
 * 挂载 FillList 测试实例。
 * @param rows 初始填充层列表
 */
function mountList(rows: readonly Twin2dFill[]) {
  return mount(FillList, { props: { modelValue: rows, hint: '还没有填充' } })
}

/** FillList 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 读取最近一次回写的填充列表。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): readonly Twin2dFill[] {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回填充表')
  return events[events.length - 1]?.[0] as readonly Twin2dFill[]
}

/**
 * 按可见标签查找对应的下拉组件。
 * @param wrapper 组件挂载封装
 * @param label 下拉标签文本
 */
function selectBy(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === label)
  if (found === undefined) throw new Error(`没有标着「${label}」的下拉`)
  return found
}

/** 验证五档填充画法的选项与切换默认行为。 */
describe('五档画法', () => {
  /** 验证画法下拉包含全部五种填充类型。 */
  it('五档一档不少', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountList([SOLID]),
      '画法',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_FILL_KINDS,
    ])
  })

  /** 验证切换到线性渐变时自带两个默认色标。 */
  it('换成渐变时自带两档色标', () => {
    const wrapper = mountList([SOLID])

    selectBy(wrapper, '画法').vm.$emit('update:modelValue', 'linear')
    const row = lastWrite(wrapper)[0]

    expect(row?.kind).toBe('linear')
    expect(row?.kind === 'linear' ? row.stops : []).toHaveLength(2)
  })

  /** 验证切换到条纹画法时默认缝隙为正数。 */
  it('换成条纹时缝隙是正数', () => {
    const wrapper = mountList([SOLID])

    selectBy(wrapper, '画法').vm.$emit('update:modelValue', 'repeat')
    const row = lastWrite(wrapper)[0]

    expect(row?.kind === 'repeat' ? row.gap : 0).toBeGreaterThan(0)
  })

  /** 验证切换到图片画法时默认引用为空并展示提示。 */
  it('换成图片档时引用是空的且当场标红', async () => {
    const wrapper = mountList([SOLID])

    selectBy(wrapper, '画法').vm.$emit('update:modelValue', 'image')
    await wrapper.setProps({ modelValue: lastWrite(wrapper) })

    expect(lastWrite(wrapper)[0]).toMatchObject({ kind: 'image', ref: '' })
    expect(wrapper.text()).toContain('整层丢掉')
  })

  /** 验证切换画法时保留原不透明度。 */
  it('换档时不透明度留着', () => {
    const wrapper = mountList([{ ...SOLID, opacity: 0.3 }])

    selectBy(wrapper, '画法').vm.$emit('update:modelValue', 'radial')

    expect(lastWrite(wrapper)[0]?.opacity).toBe(0.3)
  })

  /** 验证切换到相同画法或未知画法时不触发回写。 */
  it('换成同一档与认不出的档位都不写回', () => {
    const wrapper = mountList([SOLID])

    selectBy(wrapper, '画法').vm.$emit('update:modelValue', 'solid')
    selectBy(wrapper, '画法').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证各画法具体参数字段的编辑与校验。 */
describe('各档取值', () => {
  /** 验证纯色填充颜色经过消毒后写回。 */
  it('纯色档的颜色经消毒', async () => {
    const wrapper = mountList([SOLID])

    await wrapper
      .find('[data-test="fill-row-f1"] .dt-color__text input')
      .setValue('url(a.png)')

    expect(lastWrite(wrapper)[0]).toEqual({ ...SOLID, color: 'currentColor' })
  })

  /** 验证线性渐变角度修改后写回。 */
  it('线性渐变的角度写回', async () => {
    const wrapper = mountList([LINEAR])

    await wrapper.find('[data-test="fill-angle-f1"]').setValue('90')

    expect(lastWrite(wrapper)[0]?.kind === 'linear').toBe(true)
    expect(lastWrite(wrapper)[0]).toMatchObject({ angle: 90 })
  })

  /** 验证径向渐变圆心坐标与半径被限制在有效范围内。 */
  it('径向渐变的圆心与半径夹在 0 到 1 之间', async () => {
    const wrapper = mountList([
      {
        kind: 'radial',
        id: 'f1',
        cx: 0.5,
        cy: 0.5,
        r: 0.5,
        stops: [],
        opacity: 1,
      },
    ])

    await wrapper.find('[data-test="fill-cx-f1"]').setValue('9')
    expect(lastWrite(wrapper)[0]).toMatchObject({ cx: 1 })

    await wrapper.find('[data-test="fill-cy-f1"]').setValue('-1')
    expect(lastWrite(wrapper)[0]).toMatchObject({ cy: 0 })

    await wrapper.find('[data-test="fill-r-f1"]').setValue('0.8')
    expect(lastWrite(wrapper)[0]).toMatchObject({ r: 0.8 })
  })

  /** 验证条纹填充各参数独立写回。 */
  it('条纹档的三格几何各写各的', async () => {
    const wrapper = mountList([
      {
        kind: 'repeat',
        id: 'f1',
        angle: 45,
        color: 'currentColor',
        width: 1,
        gap: 4,
        opacity: 1,
      },
    ])

    await wrapper.find('[data-test="fill-repeat-gap-f1"]').setValue('9')
    expect(lastWrite(wrapper)[0]).toMatchObject({ gap: 9 })

    await wrapper.find('[data-test="fill-repeat-angle-f1"]').setValue('90')
    expect(lastWrite(wrapper)[0]).toMatchObject({ angle: 90 })

    await wrapper.find('[data-test="fill-repeat-width-f1"]').setValue('3')
    expect(lastWrite(wrapper)[0]).toMatchObject({ width: 3 })

    await wrapper
      .find('[data-test="fill-row-f1"] .dt-color__text input')
      .setValue('red')
    expect(lastWrite(wrapper)[0]).toMatchObject({ color: 'red' })
  })

  /** 验证不透明度修改后写回。 */
  it('不透明度写回', async () => {
    const wrapper = mountList([SOLID])

    await wrapper.find('[data-test="fill-opacity-f1"]').setValue('0.25')

    expect(lastWrite(wrapper)[0]?.opacity).toBe(0.25)
  })
})

/** 验证图片填充的引用提示与铺法选项。 */
describe('图片档', () => {
  /** 验证缺少图片引用时展示警告提示。 */
  it('缺了引用当场标红，写明后果', () => {
    const wrapper = mountList([IMAGE])

    expect(wrapper.text()).toContain('整层丢掉')
  })

  /** 验证填写图片引用后不再展示警告提示。 */
  it('填了引用就不再标红', () => {
    const wrapper = mountList([{ ...IMAGE, ref: 'asset:abc' }])

    expect(wrapper.text()).not.toContain('整层丢掉')
  })

  /** 验证铺法下拉包含全部背景铺法选项。 */
  it('四档铺法一档不少', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountList([IMAGE]),
      '铺法',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_BACKGROUND_FITS,
    ])
  })

  /** 验证选择铺法时回写对应值。 */
  it('选一档铺法写回那一档', () => {
    const wrapper = mountList([IMAGE])

    selectBy(wrapper, '铺法').vm.$emit('update:modelValue', 'tile')

    expect(lastWrite(wrapper)[0]).toMatchObject({ fit: 'tile' })
  })

  /** 验证未知铺法值不触发回写。 */
  it('认不出的铺法不写回', () => {
    const wrapper = mountList([IMAGE])

    selectBy(wrapper, '铺法').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证修改图片引用地址后写回。 */
  it('引用写回', async () => {
    const wrapper = mountList([IMAGE])

    await wrapper.find('[data-test="fill-ref-f1"]').setValue('asset:abc')

    expect(lastWrite(wrapper)[0]).toMatchObject({ ref: 'asset:abc' })
  })
})

/** 验证渐变色标子表的展示与编辑交互。 */
describe('色标子表', () => {
  /** 验证每个色标渲染为独立行。 */
  it('每档色标一行，颜色与位置各一格', () => {
    const wrapper = mountList([LINEAR])

    expect(wrapper.findAll('[data-test^="fill-stop-st"]')).toHaveLength(2)
  })

  /** 验证修改指定色标位置。 */
  it('改一档色标的位置', async () => {
    const wrapper = mountList([LINEAR])

    await wrapper.find('[data-test="fill-stop-at-st2"]').setValue('0.6')

    expect(lastWrite(wrapper)[0]).toMatchObject({
      stops: [
        { id: 'st1', color: 'red', at: 0 },
        { id: 'st2', color: 'transparent', at: 0.6 },
      ],
    })
  })

  /** 验证修改指定色标颜色不影响其余色标。 */
  it('改一档色标的颜色，同层其余色标不动', async () => {
    const wrapper = mountList([LINEAR])

    await wrapper
      .find('[data-test="fill-stop-st1"] .dt-color__text input')
      .setValue('blue')

    expect(lastWrite(wrapper)[0]).toMatchObject({
      stops: [
        { id: 'st1', color: 'blue', at: 0 },
        { id: 'st2', color: 'transparent', at: 1 },
      ],
    })
  })

  /** 验证新增色标追加到列表末尾。 */
  it('新增一档色标追加在末尾', async () => {
    const wrapper = mountList([LINEAR])

    await wrapper.find('[data-test="fill-stop-add-f1"]').trigger('click')
    const row = lastWrite(wrapper)[0]

    expect(row?.kind === 'linear' ? row.stops : []).toHaveLength(3)
  })

  /** 验证删除色标仅移除目标项。 */
  it('删一档色标只删那一档', async () => {
    const wrapper = mountList([LINEAR])

    await wrapper.find('[data-test="fill-stop-remove-st1"]').trigger('click')
    const row = lastWrite(wrapper)[0]

    expect(
      (row?.kind === 'linear' ? row.stops : []).map((stop) => stop.id),
    ).toEqual(['st2'])
  })

  /** 验证纯色填充不显示色标子表。 */
  it('纯色档不摆色标子表', () => {
    const wrapper = mountList([SOLID])

    expect(wrapper.find('[data-test="fill-stop-add-f1"]').exists()).toBe(false)
  })
})

/** 验证填充层增删、排序与失焦事件。 */
describe('增删与调序', () => {
  /** 验证空列表时显示提示与新增按钮。 */
  it('空表时只给说明与新增键', () => {
    const wrapper = mountList([])

    expect(wrapper.text()).toContain('还没有填充')
    expect(wrapper.find('[data-test="fill-add"]').exists()).toBe(true)
  })

  /** 验证新增填充层默认纯色且生成唯一标识。 */
  it('新增一层是纯色档且 id 不重名', async () => {
    const wrapper = mountList([SOLID])

    await wrapper.find('[data-test="fill-add"]').trigger('click')
    const rows = lastWrite(wrapper)

    expect(rows).toHaveLength(2)
    expect(rows[1]?.kind).toBe('solid')
    expect(rows[1]?.id).not.toBe('f1')
  })

  /** 验证删除操作仅移除目标填充层。 */
  it('删除只删被点名的那一层', async () => {
    const wrapper = mountList([SOLID, { ...SOLID, id: 'f2' }])

    await wrapper.find('[data-test="fill-remove-f1"]').trigger('click')

    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['f2'])
  })

  /** 验证上移下移调整顺序且首尾禁用对应方向按钮。 */
  it('上下各挪一格，首尾禁用', async () => {
    const wrapper = mountList([SOLID, { ...SOLID, id: 'f2' }])

    await wrapper.find('[data-test="fill-up-f2"]').trigger('click')
    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['f2', 'f1'])

    expect(
      wrapper.find('[data-test="fill-up-f1"]').attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.find('[data-test="fill-down-f2"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证焦点离开列表容器时触发 blur 事件。 */
  it('焦点离开时抛 blur', async () => {
    const wrapper = mountList([SOLID])

    await wrapper.find('.flex').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
