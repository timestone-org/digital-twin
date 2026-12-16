/**
 * @fileoverview 契约：模型检查器只落素材引用、用空串表达「透明背景」、
 * 特效关掉时把字段整段收起来、clips 空数组是「全播」而不是「一条都不播」。
 *
 * ⚠ 素材弹窗 teleport 到 body，断言一律查 `document.body`——查 wrapper 只会拿到
 * 一对空的 teleport 注释，而「找不到」看着像组件没渲染。
 */
import { TWIN_PEDESTAL_REFLECTIONS, normalizeTwinConfig } from '@dt/twin-config'
import type { TwinModelRef } from '@dt/twin-config'
import { DtSelect } from '@dt/ui'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ModelInspector from '@/pages/TwinEditor/components/inspector/ModelInspector.vue'
import type { Vec3 } from '@dt/twin-config'

/** 基准原点，「当前原点」那行读数用。 */
const ORIGIN: Vec3 = [0, 0, 0]

const api = vi.hoisted(() => ({
  getAsset: vi.fn(),
  listAssets: vi.fn(),
  listAssetKinds: vi.fn(),
  uploadAsset: vi.fn(),
  deleteAsset: vi.fn(),
}))

vi.mock('@/api/assets', () => api)

const ID = '0192f0aa-0000-7000-8000-000000000001'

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

// ⚠ 必须自动卸载：素材弹窗 teleport 到 body，上一条不卸载就直接清 body 时，
// 下一次更新会撞上已被摘掉的 teleport 容器
enableAutoUnmount(afterEach)

function makeModel(over: Record<string, unknown> = {}): TwinModelRef {
  return normalizeTwinConfig({ model: over }).model
}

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

type Wrapper = ReturnType<typeof mountModel>

function lastModel(wrapper: Wrapper): TwinModelRef {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回模型')
  return events[events.length - 1]?.[0] as TwinModelRef
}

function buttonByText(wrapper: Wrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text() === text)
  if (!found) throw new Error(`没有文案为「${text}」的按钮`)
  return found
}

function switchByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAll('button[role="switch"]')
    .find((item) => item.text() === label)
  if (!found) throw new Error(`没有名为「${label}」的开关`)
  return found
}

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

describe('坐标基准', () => {
  it('两档都摆在明面上，切一下整份写回', async () => {
    const wrapper = mountModel()

    await buttonByText(wrapper, '模型中心').trigger('click')

    expect(lastModel(wrapper).coordFrame).toBe('center')
  })

  it('缺省是模型原点', () => {
    expect(makeModel().coordFrame).toBe('model')
  })

  // 视口里的参考轴就立在这个点上，写出来用户才对得上
  it('把当前原点的世界坐标写出来', () => {
    const wrapper = mountModel(makeModel(), [10, 0, -30])

    expect(wrapper.text()).toContain('10 / 0 / -30')
  })

  // ⚠ 换基准只换读数：真去挪坐标的话，切一下整场的锚点集体偏移
  it('切基准不碰摆放里的位置', async () => {
    const wrapper = mountModel(makeModel({ position: [4, 1, -2] }))

    await buttonByText(wrapper, '模型中心').trigger('click')

    expect(lastModel(wrapper).position).toEqual([4, 1, -2])
  })
})

describe('模型素材', () => {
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

  it('重新挑模型时弹窗先选中当前那一个', async () => {
    const wrapper = mountModel(makeModel({ asset: `asset:${ID}` }))

    await buttonByText(wrapper, '选择模型').trigger('click')
    await flushPromises()
    const item = document.body.querySelector('.dt-assets__item')

    expect(item?.getAttribute('aria-current')).toBe('true')
  })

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

  it('还没挑模型时清除键是禁用的', () => {
    const wrapper = mountModel()

    expect(buttonByText(wrapper, '清除').attributes('disabled')).toBeDefined()
  })
})

describe('配置分组与场景风格', () => {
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

describe('背景', () => {
  it('关掉不透明背景写的是空串——空串才是「透明」', async () => {
    const wrapper = mountModel(makeModel({ background: '#05080f' }))
    await buttonByText(wrapper, '场景').trigger('click')

    await switchByLabel(wrapper, '不透明背景').trigger('click')

    expect(lastModel(wrapper).background).toBe('')
  })

  it('打开不透明背景给一个具体颜色，不留空串', async () => {
    const wrapper = mountModel()
    await buttonByText(wrapper, '场景').trigger('click')

    await switchByLabel(wrapper, '不透明背景').trigger('click')

    expect(lastModel(wrapper).background).not.toBe('')
  })

  it('透明时把「露出下面那层大屏」说出来', async () => {
    const wrapper = mountModel()
    await buttonByText(wrapper, '场景').trigger('click')

    expect(wrapper.text()).toContain('透明背景')
  })
})

describe('场景特效', () => {
  it('星空关着时下面的字段整段不在，不留一排灰控件', async () => {
    const wrapper = mountModel()
    await buttonByText(wrapper, '场景').trigger('click')

    expect(wrapper.text()).not.toContain('星点密度')
  })

  it('星空开了才露出密度与旋转速度', async () => {
    const wrapper = mountModel(
      makeModel({ sceneEffects: { starfield: { enabled: true } } }),
    )
    await buttonByText(wrapper, '场景').trigger('click')

    expect(wrapper.text()).toContain('星点密度')
    expect(wrapper.text()).toContain('旋转速度')
  })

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

  it('光柱开了才露出模式与上升方式', async () => {
    const wrapper = mountModel(
      makeModel({ sceneEffects: { lightColumn: { enabled: true } } }),
    )
    await buttonByText(wrapper, '场景').trigger('click')

    expect(wrapper.text()).toContain('能量罩')
    expect(wrapper.text()).toContain('循环扫描')
  })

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

describe('内置动画', () => {
  it('关着时不露出 clip 清单', async () => {
    const wrapper = mountModel()
    await buttonByText(wrapper, '动画').trigger('click')

    expect(wrapper.text()).not.toContain('要播的 clip')
  })

  it('开了之后把「留空时播放全部片段」说清楚', async () => {
    const wrapper = mountModel(makeModel({ animations: { enabled: true } }))
    await buttonByText(wrapper, '动画').trigger('click')

    expect(wrapper.text()).toContain('留空时播放全部片段')
  })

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

  it('clip 名可以手填——模型没加载时拿不到候选', async () => {
    const wrapper = mountModel(makeModel({ animations: { enabled: true } }))
    await buttonByText(wrapper, '动画').trigger('click')

    const input = wrapper.find('input[aria-label="输入动画片段名称"]')
    await input.setValue('Take 001')
    await wrapper.find('button[aria-label="添加动画片段名称"]').trigger('click')

    expect(lastModel(wrapper).animations.clips).toEqual(['Take 001'])
  })
})

describe('摆放', () => {
  it('旋转标明单位是度，不让人按弧度填', () => {
    const wrapper = mountModel()

    expect(wrapper.text()).toContain('旋转（度）')
  })

  it('自动旋转开关整份写回，不就地改 props', async () => {
    const model = makeModel()
    const wrapper = mountModel(model)

    await buttonByText(wrapper, '动画').trigger('click')
    await switchByLabel(wrapper, '自动旋转').trigger('click')

    expect(lastModel(wrapper).autoRotate).toBe(true)
    expect(model.autoRotate).toBe(false)
  })
})

it('重新打开已配置模型时显示名称而不是素材引用', async () => {
  const wrapper = mountModel(makeModel({ asset: ASSET.ref }))
  await flushPromises()
  expect(wrapper.text()).toContain('机组.glb')
  expect(wrapper.text()).not.toContain(ASSET.ref)
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
})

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

it('素材名称查询失败时显示可理解的状态，保留引用不改配置', async () => {
  api.getAsset.mockRejectedValue(new Error('404'))
  const wrapper = mountModel(makeModel({ asset: ASSET.ref }))
  await flushPromises()
  expect(wrapper.text()).toContain('模型名称暂不可用')
  expect(wrapper.text()).not.toContain(ASSET.ref)
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
})
