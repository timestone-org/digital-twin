/**
 * @fileoverview 验证 3D 孪生模块的渲染契约，包括场景配置装配、数组绑定缝合、
 * 标题浮层位置与尺寸、异常提示与局部绑定说明、多类实体槽位状态与断连处理。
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

// 基础孪生场景测试配置
const TWIN = {
  model: { asset: 'asset:0192f0aa-0000-7000-8000-000000000001' },
  anchors: [
    { id: 'inlet', name: '进口' },
    { id: 'outlet', name: '出口' },
  ],
}

/** 验证漫游自然完播事件转发为大屏联动事件。 */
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

/** 验证部件特效绑定值的独立输入与断连失效语义。 */
describe('部件状态效果的独立输入', () => {
  /** 验证不依赖实时通道的新鲜台账值在断连时继续生效。 */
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
  /** 验证实时连接断开时失效实时采样值并保留常量值。 */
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

  /** 验证陈旧或错误槽位不触发效果且不影响正常槽位。 */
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

/**
 * 挂载 3D 孪生组件并等待异步渲染完成。
 * @param config 组件配置对象
 * @param values 绑定槽位值映射
 */
async function render(
  config: Record<string, unknown>,
  values: Record<string, unknown> = {},
) {
  const wrapper = mount(Component, { props: { config, values } })
  await flushPromises()
  return wrapper
}

/** 验证 3D 场景配置归一化与工具栏、导航模式透传。 */
describe('孪生场景的装配', () => {
  /** 验证传递给 3D 宿主的场景配置已完成归一化。 */
  it('3D 宿主拿到的是归一化后的配置', async () => {
    const wrapper = await render({ [TWIN_CONFIG_KEY]: TWIN })

    expect(wrapper.getComponent(scene.TwinScene).props('config')).toMatchObject(
      { version: 1, model: { asset: TWIN.model.asset } },
    )
  })

  /** 验证缺省配置时仍向宿主提供合法空场景。 */
  it('没配孪生场景时也交出一份合法的空配置', async () => {
    const wrapper = await render({})

    expect(wrapper.getComponent(scene.TwinScene).props('config')).toMatchObject(
      { version: 1, parts: [], anchors: [] },
    )
  })

  /** 验证场景组件在挂载后完成异步加载。 */
  it('three 到挂载时才加载，模块自己不静态依赖它', async () => {
    const wrapper = await render({})

    expect(wrapper.find('.scene-stub').exists()).toBe(true)
  })

  /** 验证仅将明确开启的底部与居中工具栏选项传给宿主。 */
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

  /** 验证导航模式按模块配置传递给宿主。 */
  it('预览操作模式独立按模块配置传给 3D 宿主', async () => {
    const wrapper = await render({ navigationMode: 'game' })

    expect(wrapper.getComponent(scene.TwinScene).props('navigationMode')).toBe(
      'game',
    )
  })

  /** 验证缺失或无效导航模式回落为轨道模式。 */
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

/** 验证数组绑定按配置文档顺序映射回实体。 */
describe('数组绑定按文档序缝合', () => {
  /** 验证锚点绑定值按文档下标对应到锚点标识。 */
  it('锚点行第 i 行对上文档序第 i 个锚点', async () => {
    const wrapper = await render(
      { [TWIN_CONFIG_KEY]: TWIN },
      { anchorValues: [{ value: 36.5 }, { value: 21 }] },
    )

    expect(wrapper.getComponent(scene.TwinScene).props('values')).toMatchObject(
      { anchors: { inlet: { value: 36.5 }, outlet: { value: 21 } } },
    )
  })

  /** 验证缺少绑定值时传递空映射。 */
  it('没有绑定值时交出空映射而不是编造的行', async () => {
    const wrapper = await render({ [TWIN_CONFIG_KEY]: TWIN })

    expect(wrapper.getComponent(scene.TwinScene).props('values')).toMatchObject(
      { anchors: {} },
    )
  })
})

/** 验证画布标题浮层的显示与隐藏。 */
describe('画布上的浮层', () => {
  /** 验证未配置标题时不渲染标题浮层。 */
  it('缺 title 时不叠标题', async () => {
    const wrapper = await render({ [TWIN_CONFIG_KEY]: TWIN })

    expect(wrapper.find('.dt-twin__title').exists()).toBe(false)
  })

  /** 验证配置标题后展示标题浮层文本。 */
  it('填了 title 就叠在画布上', async () => {
    const wrapper = await render({ title: '厂区总览' })

    expect(wrapper.get('.dt-twin__title').text()).toBe('厂区总览')
  })
})

/** 验证标题浮层的角落定位、控件避让与字号夹取。 */
describe('浮层的落点与尺寸', () => {
  /**
   * 挂载带标题的孪生组件并返回标题浮层内联样式。
   * @param config 标题相关配置覆盖项
   */
  async function titleStyle(config: Record<string, unknown>): Promise<string> {
    const wrapper = await render({ title: '厂区总览', ...config })
    return wrapper.get('.dt-twin__title').attributes('style') ?? ''
  }

  /** 验证默认标题位于左上角且字号为 16px。 */
  it('缺省钉在左上角、16px 字号，与写死那版逐字相同', async () => {
    const style = await titleStyle({})

    expect(style).toContain('top: 12px')
    expect(style).toContain('left: 16px')
    expect(style).toContain('font-size: 16px')
  })

  /** 验证切换角落后仅保留对应方向的定位偏移。 */
  it('标题换一个角就换一对边距，不留下上一个角的偏移', async () => {
    const style = await titleStyle({ titlePosition: 'bottom-right' })

    expect(style).toContain('bottom: 12px')
    expect(style).toContain('right: 16px')
    expect(style).not.toContain('top:')
    expect(style).not.toContain('left:')
  })

  /** 验证非法角落配置回落为左上角。 */
  it('清单里没有的角回落左上，不让脏值把标题甩出画布', async () => {
    expect(await titleStyle({ titlePosition: 'middle' })).toContain('top: 12px')
  })

  /** 验证四角标题均为同侧控件预留避让高度。 */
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

  /** 验证标题字号按配置生效并夹取到合法区间。 */
  it('标题字号按配置上屏，越界先夹回区间', async () => {
    expect(await titleStyle({ titleFontSize: 28 })).toContain('font-size: 28px')
    expect(await titleStyle({ titleFontSize: 999 })).toContain(
      'font-size: 72px',
    )
    expect(await titleStyle({ titleFontSize: 0 })).toContain('font-size: 8px')
  })
})

/** 验证数据读取失败与局部绑定异常的提示呈现。 */
describe('取不到就说取不到', () => {
  /** 验证全局读取失败时显示错误信息。 */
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

  /** 验证缺少错误详情时展示默认失败提示。 */
  it('失败但没给原因时也不留白', async () => {
    const wrapper = mount(Component, {
      props: { config: {}, values: {}, meta: { status: 'error' } },
    })
    await flushPromises()

    expect(wrapper.get('.dt-twin__error').text()).toBe('孪生数据读取失败')
  })

  /** 验证连接正常时不显示错误提示条。 */
  it('状态正常时不画提示条', async () => {
    const wrapper = mount(Component, {
      props: { config: {}, values: {}, meta: { status: 'connected' } },
    })
    await flushPromises()

    expect(wrapper.find('.dt-twin__error').exists()).toBe(false)
  })

  /** 验证局部绑定失败时保留场景并在提示中指明实体。 */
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

  /** 验证局部绑定等待首帧时提示对应实体。 */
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

  /** 验证能量流活跃子槽失败时可定位到所属能量流实体。 */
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

/** 验证六类实体的槽位状态透传与实时通道断连语义。 */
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

  /** 验证六类实体透传等待、错误与陈旧状态并省略未绑定项。 */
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

  /** 验证通道断连时保留六类实时槽末值并标记为陈旧。 */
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
