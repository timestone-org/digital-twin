/**
 * @fileoverview 模型档位选择器测试：验证各压缩档位可用性、体积与状态文案、失败回退提示及空资源隐藏逻辑。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DtSelectOption } from '@dt/contracts'

import type { Asset, AssetVariant } from '@/api/assets'
import ModelVariantPicker from '@/pages/TwinEditor/components/inspector/ModelVariantPicker.vue'

const api = vi.hoisted(() => ({ getAsset: vi.fn() }))
vi.mock('@/api/assets', () => api)

const ID = '0192f0aa-0000-7000-8000-000000000001' // 测试资产标识
const REF = `asset:${ID}` // 测试资产引用
const MB = 1024 * 1024 // 兆字节换算基数

// 下拉选择器测试桩
const SelectStub = {
  name: 'DtSelect',
  props: ['modelValue', 'options', 'label', 'hint', 'size'],
  template: '<div data-test="select" />',
}

/**
 * 构造测试模型档位数据。
 * @param over 需要覆盖的档位字段
 */
function variant(over: Partial<AssetVariant>): AssetVariant {
  return {
    variant: 'high',
    label: '高画质',
    hint: '',
    status: 'ready',
    sizeBytes: 20 * MB,
    checksum: 'x',
    error: '',
    ...over,
  }
}

/**
 * 构造包含指定档位列表的测试资产。
 * @param variants 资产档位列表
 */
function asset(variants: AssetVariant[]): Asset {
  return {
    id: ID,
    ref: REF,
    kind: 'model',
    name: '主厂房.glb',
    contentType: 'model/gltf-binary',
    sizeBytes: 100 * MB,
    checksum: 'y',
    createdAt: '2026-08-20T00:00:00.000Z',
    createdBy: 'me',
    variants,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
})

/**
 * 渲染模型档位选择器并等待异步资产读取完成。
 * @param variants 资产档位列表
 * @param picked 当前选中的档位值
 */
async function render(variants: AssetVariant[], picked = 'original') {
  api.getAsset.mockResolvedValue(asset(variants))
  const wrapper = mount(ModelVariantPicker, {
    props: { assetRef: REF, modelValue: picked as never },
    global: { stubs: { DtSelect: SelectStub } },
  })
  await flushPromises()
  return wrapper
}

/**
 * 读取传给下拉组件的选项列表。
 * @param wrapper 组件包装器
 */
function optionsOf(wrapper: ReturnType<typeof mount>): DtSelectOption[] {
  const select = wrapper.findComponent(SelectStub)
  return select.props('options') as DtSelectOption[]
}

/**
 * 按档位值查找对应选项。
 * @param wrapper 组件包装器
 * @param value 目标档位值
 */
function optionFor(
  wrapper: ReturnType<typeof mount>,
  value: string,
): DtSelectOption {
  const found = optionsOf(wrapper).find((one) => one.value === value)
  if (found === undefined) throw new Error(`选项表里没有 ${value}`)
  return found
}

/** 模型档位选择器行为测试。 */
describe('档位选择器', () => {
  /** 验证就绪档位可选且未就绪或失败档位禁选。 */
  it('压好的档可选，没压好的禁选', async () => {
    const wrapper = await render([
      variant({ variant: 'high', status: 'ready' }),
      variant({ variant: 'medium', status: 'pending', sizeBytes: null }),
      variant({ variant: 'low', status: 'failed', sizeBytes: null }),
    ])

    expect(optionFor(wrapper, 'high').disabled).toBe(false)
    expect(optionFor(wrapper, 'medium').disabled).toBe(true)
    expect(optionFor(wrapper, 'low').disabled).toBe(true)
  })

  /** 验证原件档位始终可选。 */
  it('原件永远可选——它是压缩失败时唯一的退路', async () => {
    const wrapper = await render([
      variant({ variant: 'high', status: 'failed', sizeBytes: null }),
      variant({ variant: 'medium', status: 'failed', sizeBytes: null }),
      variant({ variant: 'low', status: 'failed', sizeBytes: null }),
    ])

    expect(optionFor(wrapper, 'original').disabled).toBe(false)
  })

  /** 验证未登记任何档位时各压缩档禁选而原件可选。 */
  it('一档都还没有登记时，三档全禁选而原件照旧', async () => {
    const wrapper = await render([])

    expect(optionFor(wrapper, 'high').disabled).toBe(true)
    expect(optionFor(wrapper, 'original').disabled).toBe(false)
  })

  /** 验证各档位文案展示对应体积信息。 */
  it('逐档标出体积——选档的人问的正是「小多少」', async () => {
    const wrapper = await render([variant({ variant: 'high' })])

    expect(optionFor(wrapper, 'high').label).toContain('20 MB')
    expect(optionFor(wrapper, 'original').label).toContain('100 MB')
  })

  /** 验证压缩中档位在文案中体现状态。 */
  it('没压好的档在文案上就说明白，不让人点了才知道', async () => {
    const wrapper = await render([
      variant({ variant: 'medium', status: 'pending', sizeBytes: null }),
    ])

    expect(optionFor(wrapper, 'medium').label).toContain('压缩中')
  })

  /** 验证已选档位失败时提示将回退使用原始模型及失败原因。 */
  it('已选的档后来失败了要当面说清会使用原始模型', async () => {
    const wrapper = await render(
      [
        variant({
          variant: 'high',
          status: 'failed',
          sizeBytes: null,
          error: '压缩超时',
        }),
      ],
      'high',
    )

    expect(wrapper.text()).toContain('使用原始模型')
    expect(wrapper.text()).toContain('压缩超时')
  })

  /** 验证未选择模型时不渲染且不请求资产详情。 */
  it('还没挑模型时整块不出现，也不去取数', () => {
    const wrapper = mount(ModelVariantPicker, {
      props: { assetRef: '', modelValue: 'original' },
      global: { stubs: { DtSelect: SelectStub } },
    })

    expect(wrapper.text()).toBe('')
    expect(api.getAsset).not.toHaveBeenCalled()
  })
})
