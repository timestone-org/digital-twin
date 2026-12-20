/** @fileoverview 图标图元属性编辑组件契约测试，覆盖五种来源切换、着色限制、素材与手绘编辑、基类联动及可视化图标选择网格。 */
import {
  TWIN_2D_FIXED_COLOR_SPRITES,
  TWIN_2D_ICO_SRC_KINDS,
  TWIN_2D_SPRITE_IDS,
  normalizePrims,
} from '@dt/twin2d'
import type { Twin2dIcoPrim, Twin2dPrim } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect, isIconName } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import IcoFields from '@/pages/Twin2dEditor/components/inspector/prim/IcoFields.vue'

/**
 * 构造用于测试的图标图元数据。
 * @param over 覆盖默认字段的属性对象
 */
function icoPrim(over: Readonly<Record<string, unknown>> = {}): Twin2dIcoPrim {
  const one = normalizePrims([{ id: 'p1', kind: 'ico', ...over }], 0)[0]
  if (one === undefined || one.kind !== 'ico')
    throw new Error('样例图标没造出来')
  return one
}

/**
 * 挂载图标图元属性编辑组件。
 * @param modelValue 初始图标图元对象
 */
function mountFields(modelValue: Twin2dIcoPrim = icoPrim()) {
  return mount(IcoFields, { props: { modelValue } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 获取组件最近一次向外写回的图标图元。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dIcoPrim {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回图标')
  const one = events[events.length - 1]?.[0] as Twin2dPrim
  if (one.kind !== 'ico') throw new Error('写回的不是图标')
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

/** 验证图标五种来源档位及切换契约。 */
describe('五来源', () => {
  /** 验证来源下拉包含全部五种图标来源。 */
  it('一档不少', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountFields(),
      'ico-kind',
    ).props('options')

    expect(options.map((one) => one.value)).toEqual([...TWIN_2D_ICO_SRC_KINDS])
  })

  /** 验证切换至各来源类型都能写回对应 kind。 */
  it('换档给的每一档都认得出 kind', () => {
    for (const kind of TWIN_2D_ICO_SRC_KINDS.filter((one) => one !== 'none')) {
      const wrapper = mountFields()

      selectAt(wrapper, 'ico-kind').vm.$emit('update:modelValue', kind)

      expect(lastWrite(wrapper).src.kind, kind).toBe(kind)
    }
  })

  /** 验证切换来源类型时不携带上一来源的值。 */
  it('换档不带旧值过去', () => {
    const wrapper = mountFields(
      icoPrim({ src: { kind: 'name', name: 'user' } }),
    )

    selectAt(wrapper, 'ico-kind').vm.$emit('update:modelValue', 'asset')

    expect(lastWrite(wrapper).src).toEqual({ kind: 'asset', ref: '' })
  })

  /** 验证重复选择当前来源或非法来源时不触发写回。 */
  it('换成本来那一档与认不出的档位都不写回', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'ico-kind').vm.$emit('update:modelValue', 'none')
    selectAt(wrapper, 'ico-kind').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证注册图标名选择与校验契约。 */
describe('注册名', () => {
  /** 验证选择已登记图标名会写回文档。 */
  it('挑一个已登记的名字写回文档', () => {
    const wrapper = mountFields(
      icoPrim({ src: { kind: 'name', name: 'user' } }),
    )

    selectAt(wrapper, 'ico-name').vm.$emit('update:modelValue', 'lock')

    expect(lastWrite(wrapper).src).toEqual({ kind: 'name', name: 'lock' })
  })

  /** 验证默认下拉可选项均为已登记图标名。 */
  it('可选项全是已登记的名字', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountFields(icoPrim({ src: { kind: 'name', name: 'user' } })),
      'ico-name',
    ).props('options')

    expect(options.length).toBeGreaterThan(0)
    expect(options.every((one) => isIconName(one.value))).toBe(true)
  })

  /** 验证未登记图标名会标红提示并保留在下拉选项中。 */
  it('未登记的名字当场标红并照样摆进下拉', () => {
    const wrapper = mountFields(
      icoPrim({ src: { kind: 'name', name: 'not-an-icon' } }),
    )
    const name = selectAt(wrapper, 'ico-name')
    const options: readonly DtSelectOption[] = name.props('options')

    expect(name.props('error')).toContain('一片空白')
    expect(options.some((one) => one.value === 'not-an-icon')).toBe(true)
  })
})

/** 验证内置图标集选择契约。 */
describe('内置图标集', () => {
  /** 验证内置图标集下拉包含全部预定义图标。 */
  it('十一枚一枚不少', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountFields(icoPrim({ src: { kind: 'sprite', id: 'ico-tap' } })),
      'ico-sprite',
    ).props('options')

    expect(options.map((one) => one.value)).toEqual([...TWIN_2D_SPRITE_IDS])
  })

  /** 验证选择内置图标会写回对应标识。 */
  it('挑一枚写回文档', () => {
    const wrapper = mountFields(
      icoPrim({ src: { kind: 'sprite', id: 'ico-tap' } }),
    )

    selectAt(wrapper, 'ico-sprite').vm.$emit('update:modelValue', 'ico-hx')

    expect(lastWrite(wrapper).src).toEqual({ kind: 'sprite', id: 'ico-hx' })
  })

  /** 验证非法内置图标标识不触发写回。 */
  it('认不出的 id 不写回', () => {
    const wrapper = mountFields(
      icoPrim({ src: { kind: 'sprite', id: 'ico-tap' } }),
    )

    selectAt(wrapper, 'ico-sprite').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证图标颜色编辑与多色图标禁用契约。 */
describe('颜色', () => {
  /** 验证内置多色图标禁用颜色输入并说明原因。 */
  it('多色图标上颜色格禁用并写明原因', () => {
    for (const id of TWIN_2D_FIXED_COLOR_SPRITES) {
      const wrapper = mountFields(icoPrim({ src: { kind: 'sprite', id } }))
      const locked = wrapper.find('[data-test="ico-color-locked"]')

      expect(locked.exists(), id).toBe(true)
      expect(locked.attributes('disabled'), id).toBeDefined()
      expect(wrapper.text()).toContain('使用内置配色')
    }
  })

  /** 验证单色图标颜色可编辑并经过安全校验。 */
  it('单色图标上颜色格照常可改', async () => {
    const wrapper = mountFields(
      icoPrim({ src: { kind: 'sprite', id: 'ico-tap' } }),
    )

    expect(wrapper.find('[data-test="ico-color-locked"]').exists()).toBe(false)
    await wrapper.find('.dt-color__text input').setValue('url(a.png)')

    expect(lastWrite(wrapper).color).toBe('currentColor')
  })
})

/** 验证素材引用与手绘图标编辑契约。 */
describe('素材与手绘', () => {
  const emptyAsset: Twin2dIcoPrim = {
    ...icoPrim(),
    src: { kind: 'asset', ref: '' },
  }

  /** 验证素材引用为空时显示错误提示。 */
  it('空素材引用当场标红', () => {
    expect(mountFields(emptyAsset).text()).toContain('落回「不画图标」')
  })

  /** 验证输入素材引用会写回文档。 */
  it('素材引用写回文档', async () => {
    const wrapper = mountFields(emptyAsset)

    await wrapper.find('[data-test="ico-asset"]').setValue('asset:abc')

    expect(lastWrite(wrapper).src).toEqual({ kind: 'asset', ref: 'asset:abc' })
  })

  /** 验证切换为手绘来源会初始化默认画幅与空笔画列表。 */
  it('手绘那一档摆画幅与几笔', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'ico-kind').vm.$emit('update:modelValue', 'draw')

    expect(lastWrite(wrapper).src).toMatchObject({
      kind: 'draw',
      viewBox: [48, 48],
      parts: [],
    })
  })

  /** 验证手绘视口宽高可独立写回。 */
  it('画幅两边各写各的', async () => {
    const drawn = icoPrim({
      src: {
        kind: 'draw',
        viewBox: [48, 48],
        parts: [{ shape: { kind: 'line', x2: 1, y2: 1 } }],
      },
    })
    const wrapper = mountFields(drawn)

    await wrapper.find('[data-test="ico-vb-h"]').setValue('24')

    expect(lastWrite(wrapper).src).toMatchObject({ viewBox: [48, 24] })
  })

  /** 验证新增笔画会写回手绘图标配置。 */
  it('加一笔写回手绘那一档', async () => {
    const drawn = icoPrim({
      src: {
        kind: 'draw',
        viewBox: [48, 48],
        parts: [{ shape: { kind: 'line', x2: 1, y2: 1 } }],
      },
    })
    const wrapper = mountFields(drawn)

    await wrapper.find('[data-test="draw-add"]').trigger('click')
    const src = lastWrite(wrapper).src

    expect(src.kind === 'draw' && src.parts.length).toBe(2)
  })
})

/** 验证基类字段合并契约。 */
describe('基类', () => {
  /** 验证修改基类字段时保留图标自身属性。 */
  it('基类那一段的改动连着图标自己的字段一起交出去', async () => {
    const wrapper = mountFields(icoPrim({ color: 'red' }))

    await wrapper.find('[data-test="base-z"]').setValue('4')

    const next = lastWrite(wrapper)
    expect(next.z).toBe(4)
    expect(next.color).toBe('red')
  })
})

/** 验证可视化图标选择网格的展示、筛选与点选契约。 */
describe('可视化图标选择网格', () => {
  /** 验证内置图标集网格展示全部图标瓦片并支持点击切换。 */
  it('内置图标集展示 11 枚可视化瓦片并可一键点选切换', async () => {
    const wrapper = mountFields(
      icoPrim({ src: { kind: 'sprite', id: 'ico-tap' } }),
    )

    expect(wrapper.find('[data-test="ico-sprite-grid"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-test^="ico-sprite-tile-"]')).toHaveLength(
      TWIN_2D_SPRITE_IDS.length,
    )

    await wrapper.get('[data-test="ico-sprite-tile-ico-hx"]').trigger('click')
    expect(lastWrite(wrapper).src).toEqual({ kind: 'sprite', id: 'ico-hx' })
  })

  /** 验证注册图标名网格支持关键字搜索筛选与点选写回。 */
  it('注册图标名支持关键字筛选并可点选可视化瓦片写回', async () => {
    const wrapper = mountFields(
      icoPrim({ src: { kind: 'name', name: 'user' } }),
    )

    const search = wrapper.get('[data-test="ico-name-search"]')
    await search.setValue('gauge')
    expect(wrapper.find('[data-test="ico-name-tile-gauge"]').exists()).toBe(
      true,
    )
    await wrapper.get('[data-test="ico-name-tile-gauge"]').trigger('click')
    expect(lastWrite(wrapper).src).toEqual({ kind: 'name', name: 'gauge' })

    await search.setValue('definitely-not-an-icon-xyz')
    expect(wrapper.find('[data-test="ico-name-empty"]').exists()).toBe(true)
  })
})
