/**
 * @fileoverview 节点传感器列表契约测试，覆盖九档锚点切换回显及药丸与读数槽位同步增删。
 */
import {
  TWIN_2D_ANCHORS,
  TWIN_2D_SENSOR_DEFAULT_AT,
  TWIN_2D_SENSOR_DEFS,
  twin2dSensorPill,
  twin2dSensorSlot,
  twin2dShippedSensorPill,
} from '@dt/twin2d'
import type {
  Twin2dAnchor9,
  Twin2dPlacement,
  Twin2dPrim,
  Twin2dSlot,
} from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import NodeSensorList from '@/pages/Twin2dEditor/components/inspector/NodeSensorList.vue'

const TT = TWIN_2D_SENSOR_DEFS[0] // 温度传感器定义样本
const FT = TWIN_2D_SENSOR_DEFS[1] // 流量传感器定义样本

/**
 * 构造指定落点的温度传感器药丸图元。
 * @param at 落点配置
 */
function ttPill(at: Twin2dPlacement = TWIN_2D_SENSOR_DEFAULT_AT): Twin2dPrim {
  return twin2dSensorPill(TT, at, 'sensor-tt')
}

/**
 * 构造指定锚点的落点配置。
 * @param anchor 九宫格锚点
 */
function anchorAt(anchor: Twin2dAnchor9): Twin2dPlacement {
  return { kind: 'anchor', anchor, dx: 0, dy: 0 }
}

/**
 * 挂载节点传感器列表组件。
 * @param layers 追加图元列表
 * @param slots 读数槽位列表
 */
function mountList(
  layers: readonly Twin2dPrim[] = [],
  slots: readonly Twin2dSlot[] = [],
) {
  return mount(NodeSensorList, { props: { layers, slots } })
}

/** 节点传感器列表挂载包装类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 获取最后一次提交的追加图元、槽位与合并键。
 * @param wrapper 挂好的面板
 */
function lastUpdate(
  wrapper: Wrapper,
): [readonly Twin2dPrim[], readonly Twin2dSlot[], string | null] {
  const events = wrapper.emitted('update')
  if (!events?.length) throw new Error('没有写回传感器')
  const last = events[events.length - 1]
  return [
    last?.[0] as readonly Twin2dPrim[],
    last?.[1] as readonly Twin2dSlot[],
    last?.[2] as string | null,
  ]
}

/**
 * 获取最后一次提交后温度药丸的落点配置。
 * @param wrapper 挂好的面板
 */
function movedAt(wrapper: Wrapper): Twin2dPlacement {
  const [layers] = lastUpdate(wrapper)
  const pill = layers.find((prim) => prim.id === 'sensor-tt-pill')
  if (pill === undefined) throw new Error('写回的图元里没有温度药丸')
  return pill.at
}

/** 验证传感器药丸九档锚点的选择、回显与隔离更新。 */
describe('九档锚点', () => {
  /** 验证全部九档锚点均可点击并写回对应落点。 */
  it('九档一档不少，点哪一档就写哪一档', async () => {
    for (const anchor of TWIN_2D_ANCHORS) {
      const wrapper = mountList([ttPill(anchorAt('t'))], [twin2dSensorSlot(TT)])

      await wrapper
        .find(`[data-test="placement-anchor-${anchor}"]`)
        .trigger('click')

      expect(movedAt(wrapper)).toEqual(anchorAt(anchor))
    }
  })

  /** 验证全部九档锚点均正确回显为按下态。 */
  it('九档各自回显成按下去的那一格', () => {
    for (const anchor of TWIN_2D_ANCHORS) {
      const wrapper = mountList([ttPill(anchorAt(anchor))])

      const pressed = wrapper
        .findAll('[role="group"] button')
        .filter((button) => button.attributes('aria-pressed') === 'true')

      expect(pressed).toHaveLength(1)
      expect(
        wrapper
          .find(`[data-test="placement-anchor-${anchor}"]`)
          .attributes('aria-pressed'),
      ).toBe('true')
    }
  })

  /** 验证移动落点携带对应传感器合并键。 */
  it('挪落点走合并撤销，键钉在这一种传感器上', async () => {
    const wrapper = mountList([ttPill()])

    await wrapper.find('[data-test="placement-anchor-br"]').trigger('click')

    expect(lastUpdate(wrapper)[2]).toBe('sensor-at:TT')
  })

  /** 验证调整单个传感器落点不影响其他传感器。 */
  it('挪一枚不动另一枚', async () => {
    const wrapper = mountList([
      ttPill(anchorAt('t')),
      twin2dSensorPill(FT, anchorAt('b'), 'sensor-ft'),
    ])

    await wrapper.find('[data-test="placement-anchor-l"]').trigger('click')

    const [layers] = lastUpdate(wrapper)
    expect(layers.find((prim) => prim.id === 'sensor-ft-pill')?.at).toEqual(
      anchorAt('b'),
    )
  })
})

/** 验证药丸图元与读数槽位的同步增删行为。 */
describe('两半同进同出', () => {
  /** 验证全部预置传感器均展示对应行。 */
  it('四种预置传感器各摆一行', () => {
    const wrapper = mountList()

    for (const def of TWIN_2D_SENSOR_DEFS) {
      expect(wrapper.find(`[data-test="sensor-row-${def.id}"]`).exists()).toBe(
        true,
      )
    }
  })

  /** 验证启用传感器同时追加药丸图元与读数槽位。 */
  it('勾上就同时落一枚药丸与一条读数槽位', async () => {
    const wrapper = mountList()

    await wrapper.find('[data-test="sensor-toggle-TT"] input').setValue(true)

    const [layers, slots, mergeKey] = lastUpdate(wrapper)
    expect(layers.map((prim) => prim.id)).toEqual(['sensor-tt-pill'])
    expect(slots.map((slot) => slot.key)).toEqual([TT.slotKey])
    expect(mergeKey).toBeNull()
  })

  /** 验证新增传感器生成出厂尺度药丸。 */
  it('勾出来的是出厂尺度那一枚，不是参考尺度那一枚', async () => {
    const wrapper = mountList()

    await wrapper.find('[data-test="sensor-toggle-TT"] input').setValue(true)

    const [layers] = lastUpdate(wrapper)
    expect(layers[0]).toEqual(
      twin2dShippedSensorPill(TT, TWIN_2D_SENSOR_DEFAULT_AT, 'sensor-tt'),
    )
    expect(layers[0]).not.toEqual(ttPill())
  })

  /** 验证已存在同键槽位时不重复追加。 */
  it('槽键已经在册就不再加一条', async () => {
    const wrapper = mountList([], [twin2dSensorSlot(TT)])

    await wrapper.find('[data-test="sensor-toggle-TT"] input').setValue(true)

    expect(lastUpdate(wrapper)[1]).toHaveLength(1)
  })

  /** 验证关闭传感器同步移除对应药丸与读数槽位。 */
  it('取消勾选就把药丸与读数槽位一起撤掉', async () => {
    const wrapper = mountList(
      [ttPill(), twin2dSensorPill(FT, anchorAt('b'), 'sensor-ft')],
      [twin2dSensorSlot(TT), twin2dSensorSlot(FT)],
    )

    await wrapper.find('[data-test="sensor-toggle-TT"] input').setValue(false)

    const [layers, slots] = lastUpdate(wrapper)
    expect(layers.map((prim) => prim.id)).toEqual(['sensor-ft-pill'])
    expect(slots.map((slot) => slot.key)).toEqual([FT.slotKey])
  })

  /** 验证未启用传感器不渲染落点控件。 */
  it('没装上的那一种不摆落点面', () => {
    const wrapper = mountList()

    expect(wrapper.find('[data-test="sensor-at-TT"]').exists()).toBe(false)
  })

  /** 验证已启用传感器回显为勾选态。 */
  it('装上的那一种回显成勾上', () => {
    const wrapper = mountList([ttPill()])

    const box = wrapper.find<HTMLInputElement>(
      '[data-test="sensor-toggle-TT"] input',
    )
    expect(box.element.checked).toBe(true)
  })

  /** 验证传感器行失焦触发断段事件。 */
  it('焦点离开就断段', async () => {
    const wrapper = mountList([ttPill()])

    await wrapper.find('[data-test="sensor-row-TT"]').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
