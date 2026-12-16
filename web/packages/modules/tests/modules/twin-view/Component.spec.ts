/**
 * @fileoverview 守孪生模块的渲染契约：配置归一后按引用交给 3D 宿主、数组绑定按
 * **文档序**缝回锚点、标题浮层钉在配置的那个角、取不到数时把原因说出来。
 * ⚠ 数组行错位一格既不报错也不空白：每条曲线都有值，只是全都接错了对象。
 */
import { TWIN_CONFIG_KEY } from '@dt/twin-config'
import { DtHelpTip } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { ComponentPublicInstance } from 'vue'

import Component from '../../../src/modules/twin-view/Component.vue'

const scene = vi.hoisted(() => ({
  TwinScene: {
    name: 'TwinSceneStub',
    props: {
      config: { type: Object, required: true },
      values: { type: Object, default: undefined },
      navigationMode: { type: String, default: undefined },
      showSceneTools: { type: Object, default: undefined },
    },
    template: '<div class="scene-stub" />',
  },
}))

vi.mock('@dt/three-core', () => scene)

const TWIN = {
  model: { asset: 'asset:0192f0aa-0000-7000-8000-000000000001' },
  anchors: [
    { id: 'inlet', name: '进口' },
    { id: 'outlet', name: '出口' },
  ],
}

it('将场景的自然完播转给大屏联动', async () => {
  const wrapper = mount(Component, { props: { config: {}, values: {} } })
  try {
    await flushPromises()
    wrapper
      .getComponent<ComponentPublicInstance>({ name: 'TwinSceneStub' })
      .vm.$emit('roamComplete')
    expect(wrapper.emitted('interaction')).toEqual([
      [{ event: 'roamComplete' }],
    ])
  } finally {
    wrapper.unmount()
  }
})

describe('部件状态效果的独立输入', () => {
  it('新鲜台账效果带采样时间但不依赖实时通道', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {
          twin: { parts: [{ id: 'ledger', effect: { enabled: true } }] },
        },
        values: { partEffectValues: [{ value: 1 }] },
        meta: {
          connectionState: 'closed',
          slots: {
            'partEffectValues[0].value': {
              state: 'ok',
              timestampMs: 10,
              dependsOnRealtime: false,
            },
          },
        },
      },
    })
    await flushPromises()
    expect(wrapper.getComponent(scene.TwinScene).props('values')).toMatchObject(
      {
        effectParts: { ledger: { value: 1 } },
      },
    )
  })
  it('实时连接断开时失效采样值，保留明确的常量值', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {
          twin: {
            parts: [
              { id: 'pump', effect: { enabled: true } },
              { id: 'constant', effect: { enabled: true } },
              { id: 'unknown', effect: { enabled: true } },
            ],
          },
        },
        values: {
          partEffectValues: [{ value: 1 }, { value: true }, { value: 1 }],
        },
        meta: {
          connectionState: 'closed',
          slots: {
            'partEffectValues[0].value': { state: 'ok', timestampMs: 10 },
            'partEffectValues[1].value': { state: 'ok' },
          },
        },
      },
    })
    await flushPromises()
    expect(wrapper.getComponent(scene.TwinScene).props('values')).toEqual(
      expect.objectContaining({ effectParts: { constant: { value: true } } }),
    )
  })

  it('陈旧或失败的槽不会继续触发效果，相邻有效槽保持正常', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {
          twin: {
            parts: [
              { id: 'stale', effect: { enabled: true } },
              { id: 'failed', effect: { enabled: true } },
              { id: 'good', effect: { enabled: true } },
            ],
          },
        },
        values: {
          partEffectValues: [{ value: 1 }, { value: 1 }, { value: 1 }],
        },
        meta: {
          connectionState: 'open',
          slots: {
            'partEffectValues[0].value': { state: 'ok', isStale: true },
            'partEffectValues[1].value': { state: 'error', message: '断线' },
            'partEffectValues[2].value': { state: 'ok', timestampMs: 10 },
          },
        },
      },
    })
    await flushPromises()
    expect(wrapper.getComponent(scene.TwinScene).props('values')).toEqual(
      expect.objectContaining({ effectParts: { good: { value: 1 } } }),
    )
  })
})

async function render(
  config: Record<string, unknown>,
  values: Record<string, unknown> = {},
) {
  const wrapper = mount(Component, { props: { config, values } })
  await flushPromises()
  return wrapper
}

describe('孪生场景的装配', () => {
  it('3D 宿主拿到的是归一化后的配置', async () => {
    const wrapper = await render({ [TWIN_CONFIG_KEY]: TWIN })

    expect(wrapper.getComponent(scene.TwinScene).props('config')).toMatchObject(
      { version: 1, model: { asset: TWIN.model.asset } },
    )
  })

  it('没配孪生场景时也交出一份合法的空配置', async () => {
    const wrapper = await render({})

    expect(wrapper.getComponent(scene.TwinScene).props('config')).toMatchObject(
      { version: 1, parts: [], anchors: [] },
    )
  })

  it('three 到挂载时才加载，模块自己不静态依赖它', async () => {
    const wrapper = await render({})

    expect(wrapper.find('.scene-stub').exists()).toBe(true)
  })

  it.each([
    { config: { controlsAtBottom: true }, expected: { bottom: true } },
    {
      config: { controlsAtBottom: true, centerSceneControls: false },
      expected: { bottom: true },
    },
    { config: { centerSceneControls: true }, expected: { bottom: false } },
    {
      config: { controlsAtBottom: true, centerSceneControls: true },
      expected: { bottom: true, centered: true },
    },
  ])('只把明确开启的底部居中选项传给 3D 宿主', async ({ config, expected }) => {
    const wrapper = await render(config)
    try {
      expect(
        wrapper.getComponent(scene.TwinScene).props('showSceneTools'),
      ).toEqual({ enabled: false, collapsed: false, ...expected })
    } finally {
      wrapper.unmount()
    }
  })

  it('预览操作模式独立按模块配置传给 3D 宿主', async () => {
    const wrapper = await render({ navigationMode: 'game' })

    expect(wrapper.getComponent(scene.TwinScene).props('navigationMode')).toBe(
      'game',
    )
  })

  it('缺少或写错预览操作模式时回落到现有的轨道操作', async () => {
    const missing = await render({})
    const invalid = await render({ navigationMode: 'fly' })

    expect(missing.getComponent(scene.TwinScene).props('navigationMode')).toBe(
      'orbit',
    )
    expect(invalid.getComponent(scene.TwinScene).props('navigationMode')).toBe(
      'orbit',
    )
  })
})

describe('数组绑定按文档序缝合', () => {
  it('锚点行第 i 行对上文档序第 i 个锚点', async () => {
    const wrapper = await render(
      { [TWIN_CONFIG_KEY]: TWIN },
      { anchorValues: [{ value: 36.5 }, { value: 21 }] },
    )

    expect(wrapper.getComponent(scene.TwinScene).props('values')).toMatchObject(
      { anchors: { inlet: { value: 36.5 }, outlet: { value: 21 } } },
    )
  })

  it('没有绑定值时交出空映射而不是编造的行', async () => {
    const wrapper = await render({ [TWIN_CONFIG_KEY]: TWIN })

    expect(wrapper.getComponent(scene.TwinScene).props('values')).toMatchObject(
      { anchors: {} },
    )
  })
})

describe('画布上的浮层', () => {
  it('缺 title 时不叠标题', async () => {
    const wrapper = await render({ [TWIN_CONFIG_KEY]: TWIN })

    expect(wrapper.find('.dt-twin__title').exists()).toBe(false)
  })

  it('填了 title 就叠在画布上', async () => {
    const wrapper = await render({ title: '厂区总览' })

    expect(wrapper.get('.dt-twin__title').text()).toBe('厂区总览')
  })
})

describe('浮层的落点与尺寸', () => {
  async function titleStyle(config: Record<string, unknown>): Promise<string> {
    const wrapper = await render({ title: '厂区总览', ...config })
    return wrapper.get('.dt-twin__title').attributes('style') ?? ''
  }

  it('缺省钉在左上角、16px 字号，与写死那版逐字相同', async () => {
    const style = await titleStyle({})

    expect(style).toContain('top: 12px')
    expect(style).toContain('left: 16px')
    expect(style).toContain('font-size: 16px')
  })

  it('标题换一个角就换一对边距，不留下上一个角的偏移', async () => {
    const style = await titleStyle({ titlePosition: 'bottom-right' })

    expect(style).toContain('bottom: 12px')
    expect(style).toContain('right: 16px')
    expect(style).not.toContain('top:')
    expect(style).not.toContain('left:')
  })

  it('清单里没有的角回落左上，不让脏值把标题甩出画布', async () => {
    expect(await titleStyle({ titlePosition: 'middle' })).toContain('top: 12px')
  })

  it.each(['top-left', 'top-right', 'bottom-left', 'bottom-right'])(
    '标题位于 %s 时，两个同侧控件为标题留出完整一行',
    async (corner) => {
      const wrapper = await render({
        title: '车间',
        titlePosition: corner,
        titleFontSize: 32,
      })
      expect(wrapper.get('.dt-twin').attributes('style')).toContain(
        `--twin-${corner.startsWith('top-') ? 'top' : 'bottom'}-inset: 60px`,
      )
      await wrapper.setProps({ config: { title: '' } })
      expect(wrapper.get('.dt-twin').attributes('style') ?? '').not.toContain(
        'inset',
      )
    },
  )

  it('标题字号按配置上屏，越界先夹回区间', async () => {
    expect(await titleStyle({ titleFontSize: 28 })).toContain('font-size: 28px')
    expect(await titleStyle({ titleFontSize: 999 })).toContain(
      'font-size: 72px',
    )
    expect(await titleStyle({ titleFontSize: 0 })).toContain('font-size: 8px')
  })
})

describe('取不到就说取不到', () => {
  it('取数失败时把原因写在画布上', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {},
        values: {},
        meta: { status: 'error', errorMessage: '点位不存在' },
      },
    })
    await flushPromises()

    expect(wrapper.get('.dt-twin__error').text()).toBe('点位不存在')
  })

  it('失败但没给原因时也不留白', async () => {
    const wrapper = mount(Component, {
      props: { config: {}, values: {}, meta: { status: 'error' } },
    })
    await flushPromises()

    expect(wrapper.get('.dt-twin__error').text()).toBe('孪生数据读取失败')
  })

  it('状态正常时不画提示条', async () => {
    const wrapper = mount(Component, {
      props: { config: {}, values: {}, meta: { status: 'connected' } },
    })
    await flushPromises()

    expect(wrapper.find('.dt-twin__error').exists()).toBe(false)
  })

  it('局部绑定失败时保留场景，并在说明中指明实体', async () => {
    const wrapper = mount(Component, {
      props: {
        config: { [TWIN_CONFIG_KEY]: TWIN },
        values: {},
        meta: {
          status: 'error',
          slots: {
            'anchorValues[0].value': {
              state: 'error',
              message: '点位不存在',
            },
          },
        },
      },
    })
    await flushPromises()

    expect(wrapper.find('.scene-stub').exists()).toBe(true)
    expect(wrapper.get('.dt-twin__error').text()).toContain('1 个绑定取数失败')
    expect(wrapper.getComponent(DtHelpTip).props('text')).toContain('进口')
    expect(wrapper.getComponent(DtHelpTip).props('text')).toContain(
      '点位不存在',
    )
  })

  it('局部绑定等待首帧时指明正在等待的实体', async () => {
    const wrapper = mount(Component, {
      props: {
        config: { [TWIN_CONFIG_KEY]: TWIN },
        values: {},
        meta: {
          status: 'loading',
          slots: { 'anchorValues[1].value': { state: 'pending' } },
        },
      },
    })
    await flushPromises()

    expect(wrapper.get('.dt-twin__pending').text()).toContain(
      '1 个绑定等待首帧',
    )
    expect(wrapper.getComponent(DtHelpTip).props('text')).toContain('出口')
  })

  it('能量流的活跃子槽失败时仍能回查到实体', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {
          [TWIN_CONFIG_KEY]: {
            ...TWIN,
            flows: [{ id: 'f1', name: '冷却水' }],
          },
        },
        values: {},
        meta: {
          status: 'error',
          slots: {
            'flowValues[0].active': {
              state: 'error',
              message: '活跃状态取不到',
            },
          },
        },
      },
    })
    await flushPromises()

    const detail = wrapper.getComponent(DtHelpTip).props('text')
    expect(detail).toContain('冷却水（f1）')
    expect(detail).toContain('活跃状态取不到')
  })
})

describe('六类实体透传槽位状态与通道断连', () => {
  const FULL_SCENE = {
    model: {
      asset: 'asset:0192f0aa-0000-7000-8000-000000000001',
      animations: { controls: [{ clip: 'Spin', mode: 'point' }] },
      effect: {
        enabled: true,
        effectId: '0192f0aa-0000-7000-8000-000000000002',
        variables: [
          { key: 'fanSpeed', mode: 'point' },
          { key: 'constGain', mode: 'point' },
        ],
      },
    },
    parts: [
      {
        id: 'pump',
        name: '水泵',
        tint: { stops: [{ match: 'equals', equals: '1', color: '#00ff00' }] },
        effect: { enabled: true },
        detail: {
          fields: [
            { key: 'power', label: '功率', staticText: '50' },
            { key: 'note', label: '说明', staticText: '静态说明' },
          ],
        },
      },
    ],
    anchors: [
      { id: 'inlet', name: '进口' },
      { id: 'outlet', name: '出口' },
    ],
    panels: [
      {
        id: 'p1',
        fields: [
          { key: 'temp', label: '温度', staticText: '25.0' },
          { key: 'staticOnly', label: '额定', staticText: '额定值' },
        ],
      },
    ],
    arrows: [
      { id: 'ar1', labelText: '进风 12' },
      { id: 'ar2', labelText: '静态箭头' },
    ],
    flows: [{ id: 'f1', name: '冷水' }],
  }

  it('六类实体透传 pending/error/isStale，未绑定元素不产出条目', async () => {
    const wrapper = mount(Component, {
      props: {
        config: { [TWIN_CONFIG_KEY]: FULL_SCENE },
        values: {
          panelValues: [{ value: 31.2 }],
          anchorValues: [{ value: 19.5 }],
        },
        meta: {
          connectionState: 'open',
          slots: {
            'partValues[0].value': { state: 'error', message: '离线' },
            'anchorValues[0].value': {
              state: 'ok',
              timestampMs: 100,
              isStale: true,
            },
            'panelValues[0].value': {
              state: 'ok',
              timestampMs: 100,
              isStale: true,
            },
            'arrowValues[0].value': { state: 'pending' },
            'flowValues[0].intensity': { state: 'error', message: '读失败' },
            'partFieldValues[0].value': { state: 'pending' },
          },
        },
      },
    })
    try {
      await flushPromises()
      expect(wrapper.getComponent(scene.TwinScene).props('values')).toEqual({
        animations: { Spin: null },
        modelEffects: {},
        effectParts: {},
        parts: { pump: { value: undefined, state: 'error' } },
        anchors: { inlet: { value: 19.5, state: 'ok', isStale: true } },
        panels: { 'p1::temp': { value: 31.2, state: 'ok', isStale: true } },
        arrows: { ar1: { value: undefined, state: 'pending' } },
        flows: {
          f1: { intensity: undefined, active: undefined, state: 'error' },
        },
        partFields: { 'pump::power': { value: undefined, state: 'pending' } },
      })
    } finally {
      wrapper.unmount()
    }
  })

  it('实时通道断连时六类实时槽保留最后值并标陈旧，同时保持模型特效与动画过滤语义', async () => {
    const wrapper = mount(Component, {
      props: {
        config: { [TWIN_CONFIG_KEY]: FULL_SCENE },
        values: {
          animationValues: [{ value: 1 }],
          modelEffectValues: [{ value: 50 }, { value: 2 }],
          partEffectValues: [{ value: 1 }],
          partValues: [{ value: 1 }],
          anchorValues: [{ value: 22.1 }, { value: 10 }],
          panelValues: [{ value: 36.6 }],
          arrowValues: [{ value: 4.5 }],
          flowValues: [{ intensity: 0.7, active: true }],
          partFieldValues: [{ value: 120 }],
        },
        meta: {
          connectionState: 'closed',
          slots: {
            'modelEffectValues[0].value': { state: 'ok', timestampMs: 100 },
            'modelEffectValues[1].value': { state: 'ok' },
            'partEffectValues[0].value': { state: 'ok', timestampMs: 100 },
            'partValues[0].value': { state: 'ok', timestampMs: 100 },
            'anchorValues[0].value': { state: 'ok', timestampMs: 100 },
            'anchorValues[1].value': {
              state: 'ok',
              timestampMs: 100,
              dependsOnRealtime: false,
            },
            'panelValues[0].value': { state: 'ok', timestampMs: 100 },
            'arrowValues[0].value': { state: 'ok', timestampMs: 100 },
            'flowValues[0].intensity': { state: 'ok', timestampMs: 100 },
            'partFieldValues[0].value': { state: 'ok', timestampMs: 100 },
          },
        },
      },
    })
    try {
      await flushPromises()
      expect(wrapper.getComponent(scene.TwinScene).props('values')).toEqual({
        animations: { Spin: null },
        modelEffects: { constGain: 2 },
        effectParts: {},
        parts: { pump: { value: 1, state: 'ok', isStale: true } },
        anchors: {
          inlet: { value: 22.1, state: 'ok', isStale: true },
          outlet: { value: 10, state: 'ok' },
        },
        panels: { 'p1::temp': { value: 36.6, state: 'ok', isStale: true } },
        arrows: { ar1: { value: 4.5, state: 'ok', isStale: true } },
        flows: {
          f1: { intensity: 0.7, active: true, state: 'ok', isStale: true },
        },
        partFields: {
          'pump::power': { value: 120, state: 'ok', isStale: true },
        },
      })
    } finally {
      wrapper.unmount()
    }
  })
})
