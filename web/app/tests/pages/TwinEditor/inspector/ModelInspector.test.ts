/**
 * @fileoverview 验证模型检查器的坐标基准、素材引用、场景风格、场景特效与内置动画配置契约。
 */
import { TWIN_PEDESTAL_REFLECTIONS, normalizeTwinConfig } from '@dt/twin-config'
import type { TwinModelRef } from '@dt/twin-config'
import { DtSelect } from '@dt/ui'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ModelInspector from '@/pages/TwinEditor/components/inspector/ModelInspector.vue'
import type { Vec3 } from '@dt/twin-config'

const ORIGIN: Vec3 = [0, 0, 0] // 基准原点读数

const api = vi.hoisted(() => ({
  getAsset: vi.fn(),
  listAssets: vi.fn(),
  listAssetKinds: vi.fn(),
  uploadAsset: vi.fn(),
  deleteAsset: vi.fn(),
}))

vi.mock('@/api/assets', () => api)

const ID = '0192f0aa-0000-7000-8000-000000000001' // 测试素材编号

// 测试用模型素材信息
const ASSET = {
  id: ID,
  ref: `asset:${ID}`,
  kind: 'model' as const,
  name: '机组.glb',
  contentType: 'model/gltf-binary',
  sizeBytes: 2048,
  checksum: 'x',
  createdAt: '2026-08-15T00:00:00.000Z',
  createdBy: 'me',
}

enableAutoUnmount(afterEach)

/**
 * 构造归一化后的模型配置。
 * @param over 需要覆盖的模型字段
 */
function makeModel(over: Record<string, unknown> = {}): TwinModelRef {
  return normalizeTwinConfig({ model: over }).model
}

/**
 * 挂载模型检查器组件。
 * @param modelValue 初始模型配置
 * @param frameOrigin 当前坐标基准原点
 */
function mountModel(
  modelValue: TwinModelRef = makeModel(),
  frameOrigin: Vec3 = ORIGIN,
) {
  return mount(ModelInspector, {
    props: { modelValue, frameOrigin },
    attachTo: document.body,
    global: { plugins: [createPinia()] },
  })
}

/** 模型检查器组件包装器类型。 */
type Wrapper = ReturnType<typeof mountModel>

/**
 * 读取最后一次写回的模型配置。
 * @param wrapper 组件包装器
 */
function lastModel(wrapper: Wrapper): TwinModelRef {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回模型')
  return events[events.length - 1]?.[0] as TwinModelRef
}

/**
 * 按按钮文本查找按钮包装器。
 * @param wrapper 组件包装器
 * @param text 按钮文案
 */
function buttonByText(wrapper: Wrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text() === text)
  if (!found) throw new Error(`没有文案为「${text}」的按钮`)
  return found
}

/**
 * 按标签文本查找开关包装器。
 * @param wrapper 组件包装器
 * @param label 开关文案
 */
function switchByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAll('button[role="switch"]')
    .find((item) => item.text() === label)
  if (!found) throw new Error(`没有名为「${label}」的开关`)
  return found
}

/**
 * 按标签文本查找下拉组件。
 * @param wrapper 组件包装器
 * @param label 下拉标签
 */
function selectByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === label)
  if (!found) throw new Error(`没有名为「${label}」的下拉`)
  return found
}

beforeEach(() => {
  vi.resetAllMocks()
  api.listAssetKinds.mockResolvedValue([
    {
      kind: 'model',
      label: '三维模型',
      contentTypes: ['model/gltf-binary'],
      maxBytes: 1024 * 1024,
    },
  ])
  api.listAssets.mockResolvedValue([ASSET])
  api.getAsset.mockResolvedValue({ ...ASSET, variants: [] })
})

/** 验证坐标基准切换与原点展示契约。 */
describe('坐标基准', () => {
  /** 验证切换坐标基准会写回完整模型配置。 */
  it('两档都摆在明面上，切一下整份写回', async () => {
    const wrapper = mountModel()

    await buttonByText(wrapper, '模型中心').trigger('click')

    expect(lastModel(wrapper).coordFrame).toBe('center')
  })

  /** 验证坐标基准默认为模型原点。 */
  it('缺省是模型原点', () => {
    expect(makeModel().coordFrame).toBe('model')
  })

  /** 验证检查器展示当前基准原点的世界坐标。 */
  it('把当前原点的世界坐标写出来', () => {
    const wrapper = mountModel(makeModel(), [10, 0, -30])

    expect(wrapper.text()).toContain('10 / 0 / -30')
  })

  /** 验证切换坐标基准不会修改模型摆放位置。 */
  it('切基准不碰摆放里的位置', async () => {
    const wrapper = mountModel(makeModel({ position: [4, 1, -2] }))

    await buttonByText(wrapper, '模型中心').trigger('click')

    expect(lastModel(wrapper).position).toEqual([4, 1, -2])
  })
})

/** 验证模型素材选择、预选与清除契约。 */
describe('模型素材', () => {
  /** 验证选中素材后写回素材引用标识。 */
  it('挑完落库的是 asset: 引用而不是下载地址', async () => {
    const wrapper = mountModel()

    await buttonByText(wrapper, '选择模型').trigger('click')
    await flushPromises()
    const item = document.body.querySelector('.dt-assets__item')
    if (!(item instanceof HTMLElement)) throw new Error('弹窗里没有素材项')
    item.click()
    await flushPromises()
    const confirm = [...document.body.querySelectorAll('button')].find(
      (button) => (button.textContent ?? '').trim() === '选用',
    )
    confirm?.click()
    await flushPromises()

    expect(lastModel(wrapper).asset).toBe(`asset:${ID}`)
  })

  /** 验证重新打开素材弹窗时会预选当前模型素材。 */
  it('重新挑模型时弹窗先选中当前那一个', async () => {
    const wrapper = mountModel(makeModel({ asset: `asset:${ID}` }))

    await buttonByText(wrapper, '选择模型').trigger('click')
    await flushPromises()
    const item = document.body.querySelector('.dt-assets__item')

    expect(item?.getAttribute('aria-current')).toBe('true')
  })

  /** 验证清除素材时会清空引用并重置模型特效配置。 */
  it('清除把引用清成空串，并同步重置旧模型特效避免残留脏引用', async () => {
    const wrapper = mountModel(
      makeModel({
        asset: `asset:${ID}`,
        effect: {
          enabled: true,
          effectId: '0192f0aa-0000-7000-8000-000000000099',
          variables: [{ key: 'fanFrequency', mode: 'point' }],
        },
      }),
    )

    await buttonByText(wrapper, '清除').trigger('click')

    const next = lastModel(wrapper)
    expect(next.asset).toBe('')
    expect(next.effect.enabled).toBe(false)
    expect(next.effect.effectId).toBe('')
    expect(next.effect.variables).toEqual([])
  })

  /** 验证未选择模型时清除按钮处于禁用态。 */
  it('还没挑模型时清除键是禁用的', () => {
    const wrapper = mountModel()

    expect(buttonByText(wrapper, '清除').attributes('disabled')).toBeDefined()
  })
})

/** 验证配置分组切换与场景风格预设契约。 */
describe('配置分组与场景风格', () => {
  /** 验证切换配置分组仅变更可见控件而不修改配置。 */
  it('切换分组只改变可见控件，返回模型时保留原有设置', async () => {
    const wrapper = mountModel(makeModel({ scale: 1.5 }))
    expect(wrapper.text()).toContain('模型变换')
    expect(wrapper.text()).not.toContain('场景风格')
    await buttonByText(wrapper, '场景').trigger('click')
    expect(wrapper.text()).toContain('场景风格')
    expect(wrapper.text()).not.toContain('模型变换')
    await buttonByText(wrapper, '动画').trigger('click')
    expect(wrapper.text()).toContain('自动旋转')
    expect(wrapper.text()).not.toContain('启用底座')
    await buttonByText(wrapper, '模型').trigger('click')
    expect(wrapper.get('[role="spinbutton"]').attributes('aria-valuenow')).toBe(
      '1.5',
    )
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证选择场景风格预设会写入完整外观并保留模型与动画。 */
  it.each([
    ['科技展台', true, false],
    ['极光扫描', true, true],
    ['透明叠加', false, false],
  ] as const)(
    '%s 一次写入可往返的场景外观并保留模型与动画',
    async (label, pedestal, scan) => {
      const model = makeModel({
        asset: ASSET.ref,
        scale: 1.8,
        autoRotate: true,
        background: '#001122',
      })
      const wrapper = mountModel(model)
      await buttonByText(wrapper, '场景').trigger('click')
      await buttonByText(wrapper, label).trigger('click')
      const next = lastModel(wrapper)
      expect(wrapper.emitted('update:modelValue')).toHaveLength(1)
      expect(next).toMatchObject({
        asset: ASSET.ref,
        scale: 1.8,
        autoRotate: true,
        animations: model.animations,
      })
      expect(next.sceneEffects.pedestal.enabled).toBe(pedestal)
      expect(next.sceneEffects.lightColumn.enabled).toBe(scan)
      expect(normalizeTwinConfig({ model: next }).model).toEqual(next)
      await wrapper.setProps({ modelValue: next })
      expect(buttonByText(wrapper, label).attributes('aria-pressed')).toBe(
        'true',
      )
      await wrapper.setProps({ modelValue: { ...next, background: '#020304' } })
      expect(buttonByText(wrapper, label).attributes('aria-pressed')).toBe(
        'false',
      )
    },
  )

  /** 验证重新开启不透明背景会恢复关闭前的颜色。 */
  it('重新打开背景时还原刚关闭的颜色', async () => {
    const model = makeModel({ background: '#164053' })
    const wrapper = mountModel(model)
    await buttonByText(wrapper, '场景').trigger('click')
    await switchByLabel(wrapper, '不透明背景').trigger('click')
    await wrapper.setProps({ modelValue: lastModel(wrapper) })
    await switchByLabel(wrapper, '不透明背景').trigger('click')
    expect(lastModel(wrapper).background).toBe('#164053')
  })
})

/** 验证透明与不透明背景开关契约。 */
describe('背景', () => {
  /** 验证关闭不透明背景会写入空字符串。 */
  it('关掉不透明背景写的是空串——空串才是「透明」', async () => {
    const wrapper = mountModel(makeModel({ background: '#05080f' }))
    await buttonByText(wrapper, '场景').trigger('click')

    await switchByLabel(wrapper, '不透明背景').trigger('click')

    expect(lastModel(wrapper).background).toBe('')
  })

  /** 验证开启不透明背景会写入非空颜色值。 */
  it('打开不透明背景给一个具体颜色，不留空串', async () => {
    const wrapper = mountModel()
    await buttonByText(wrapper, '场景').trigger('click')

    await switchByLabel(wrapper, '不透明背景').trigger('click')

    expect(lastModel(wrapper).background).not.toBe('')
  })

  /** 验证透明背景状态下展示相应说明。 */
  it('透明时把「露出下面那层大屏」说出来', async () => {
    const wrapper = mountModel()
    await buttonByText(wrapper, '场景').trigger('click')

    expect(wrapper.text()).toContain('透明背景')
  })
})

/** 验证场景特效子项显隐与局部更新契约。 */
describe('场景特效', () => {
  /** 验证星空关闭时隐藏关联配置字段。 */
  it('星空关着时下面的字段整段不在，不留一排灰控件', async () => {
    const wrapper = mountModel()
    await buttonByText(wrapper, '场景').trigger('click')

    expect(wrapper.text()).not.toContain('星点密度')
  })

  /** 验证星空开启后显示密度与旋转速度字段。 */
  it('星空开了才露出密度与旋转速度', async () => {
    const wrapper = mountModel(
      makeModel({ sceneEffects: { starfield: { enabled: true } } }),
    )
    await buttonByText(wrapper, '场景').trigger('click')

    expect(wrapper.text()).toContain('星点密度')
    expect(wrapper.text()).toContain('旋转速度')
  })

  /** 验证底座反射选项覆盖全部枚举常量值。 */
  it('反射档的选项从常量联合生成，不手抄一份', async () => {
    const wrapper = mountModel(
      makeModel({ sceneEffects: { pedestal: { enabled: true } } }),
    )
    await buttonByText(wrapper, '场景').trigger('click')

    const options: unknown = selectByLabel(wrapper, '反射').props('options')
    const serialized = JSON.stringify(options)
    for (const value of TWIN_PEDESTAL_REFLECTIONS) {
      expect(serialized).toContain(`"${value}"`)
    }
    expect(options).toHaveLength(TWIN_PEDESTAL_REFLECTIONS.length)
  })

  /** 验证光柱开启后显示模式与上升方式字段。 */
  it('光柱开了才露出模式与上升方式', async () => {
    const wrapper = mountModel(
      makeModel({ sceneEffects: { lightColumn: { enabled: true } } }),
    )
    await buttonByText(wrapper, '场景').trigger('click')

    expect(wrapper.text()).toContain('能量罩')
    expect(wrapper.text()).toContain('循环扫描')
  })

  /** 验证修改单个场景特效子项会完整保留其他特效配置。 */
  it('改一段特效回的是整份模型，其余两段原样带上', async () => {
    const model = makeModel({ sceneEffects: { starfield: { enabled: true } } })
    const wrapper = mountModel(model)
    await buttonByText(wrapper, '场景').trigger('click')

    await switchByLabel(wrapper, '星云辉光背景').trigger('click')

    const next = lastModel(wrapper)
    expect(next.sceneEffects.starfield.nebula).toBe(true)
    expect(next.sceneEffects.pedestal).toEqual(model.sceneEffects.pedestal)
    expect(model.sceneEffects.starfield.nebula).toBe(false)
  })
})

/** 验证模型内置动画片段配置契约。 */
describe('内置动画', () => {
  /** 验证动画关闭时隐藏片段列表。 */
  it('关着时不露出 clip 清单', async () => {
    const wrapper = mountModel()
    await buttonByText(wrapper, '动画').trigger('click')

    expect(wrapper.text()).not.toContain('要播的 clip')
  })

  /** 验证动画开启后提示留空将播放全部片段。 */
  it('开了之后把「留空时播放全部片段」说清楚', async () => {
    const wrapper = mountModel(makeModel({ animations: { enabled: true } }))
    await buttonByText(wrapper, '动画').trigger('click')

    expect(wrapper.text()).toContain('留空时播放全部片段')
  })

  /** 验证可从已加载的非重名动画列表中选取片段。 */
  it('已加载的动画可以从列表选取，重名片段不作为独立候选', async () => {
    const wrapper = mountModel(makeModel({ animations: { enabled: true } }))
    await wrapper.setProps({
      animationClips: [
        { name: 'Fan_spin', ambiguous: false, duration: 1, nodes: [] },
        { name: 'duplicate', ambiguous: true, duration: 2, nodes: [] },
      ],
    })
    await buttonByText(wrapper, '动画').trigger('click')
    await wrapper.get('[aria-label="选择动画片段"]').trigger('click')
    await flushPromises()
    const options = [
      ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
    ]
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      'Fan_spin',
    ])
    options[0]?.click()
    await flushPromises()
    expect(lastModel(wrapper).animations.clips).toEqual(['Fan_spin'])
  })

  /** 验证支持手动输入并添加动画片段名称。 */
  it('clip 名可以手填——模型没加载时拿不到候选', async () => {
    const wrapper = mountModel(makeModel({ animations: { enabled: true } }))
    await buttonByText(wrapper, '动画').trigger('click')

    const input = wrapper.find('input[aria-label="输入动画片段名称"]')
    await input.setValue('Take 001')
    await wrapper.find('button[aria-label="添加动画片段名称"]').trigger('click')

    expect(lastModel(wrapper).animations.clips).toEqual(['Take 001'])
  })
})

/** 验证模型摆放与自动旋转配置契约。 */
describe('摆放', () => {
  /** 验证旋转字段标明单位为度。 */
  it('旋转标明单位是度，不让人按弧度填', () => {
    const wrapper = mountModel()

    expect(wrapper.text()).toContain('旋转（度）')
  })

  /** 验证自动旋转开关写回新对象且不修改原 props。 */
  it('自动旋转开关整份写回，不就地改 props', async () => {
    const model = makeModel()
    const wrapper = mountModel(model)

    await buttonByText(wrapper, '动画').trigger('click')
    await switchByLabel(wrapper, '自动旋转').trigger('click')

    expect(lastModel(wrapper).autoRotate).toBe(true)
    expect(model.autoRotate).toBe(false)
  })
})

/** 验证已配置模型回显素材名称而非引用标识。 */
it('重新打开已配置模型时显示名称而不是素材引用', async () => {
  const wrapper = mountModel(makeModel({ asset: ASSET.ref }))
  await flushPromises()
  expect(wrapper.text()).toContain('机组.glb')
  expect(wrapper.text()).not.toContain(ASSET.ref)
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
})

/** 验证切换模型时忽略过期素材名称响应。 */
it('切换模型时迟到的名称不会盖过当前模型', async () => {
  let finish: ((asset: typeof ASSET) => void) | undefined
  api.getAsset.mockImplementation((id: string) =>
    id === ID
      ? new Promise<typeof ASSET>((resolve) => {
          finish = resolve
        })
      : Promise.resolve({ ...ASSET, name: '新模型.glb', variants: [] }),
  )
  const wrapper = mountModel(makeModel({ asset: ASSET.ref }))
  await wrapper.setProps({
    modelValue: makeModel({
      asset: 'asset:0192f0aa-0000-7000-8000-000000000002',
    }),
  })
  await flushPromises()
  finish?.(ASSET)
  await flushPromises()
  expect(wrapper.text()).toContain('新模型.glb')
  expect(wrapper.text()).not.toContain('机组.glb')
})

/** 验证素材名称查询失败时展示提示且不修改配置。 */
it('素材名称查询失败时显示可理解的状态，保留引用不改配置', async () => {
  api.getAsset.mockRejectedValue(new Error('404'))
  const wrapper = mountModel(makeModel({ asset: ASSET.ref }))
  await flushPromises()
  expect(wrapper.text()).toContain('模型名称暂不可用')
  expect(wrapper.text()).not.toContain(ASSET.ref)
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
})
