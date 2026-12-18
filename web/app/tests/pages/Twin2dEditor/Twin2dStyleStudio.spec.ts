/**
 * @fileoverview 页内全宽节点样式工作台（`Twin2dStyleStudio` + `StyleStudioLeftRail` +
 * `StyleStudioInspector`）的 L2 集成测试：验证顶栏操作、左侧四标签、右侧上下文检查器、
 * 轮廓/引脚预设、工作台键盘快捷键及空态兜底。
 */
import { TWIN_2D_BUILTIN_NODE_STYLES, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNodeStyle } from '@dt/twin2d'
import { DtNumberInput, DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import ColorField from '@/pages/Twin2dEditor/components/fields/ColorField.vue'
import PortList from '@/pages/Twin2dEditor/components/fields/PortList.vue'
import SlotList from '@/pages/Twin2dEditor/components/fields/SlotList.vue'
import PrimFields from '@/pages/Twin2dEditor/components/inspector/PrimFields.vue'
import VariantFields from '@/pages/Twin2dEditor/components/inspector/VariantFields.vue'
import StyleStudioCanvas from '@/pages/Twin2dEditor/components/StyleStudioCanvas.vue'
import Twin2dStyleStudio from '@/pages/Twin2dEditor/components/Twin2dStyleStudio.vue'

function makeConfig(): Twin2dConfig {
  const builtin = TWIN_2D_BUILTIN_NODE_STYLES[0]
  if (builtin === undefined) throw new Error('预置库为空')
  return normalizeTwin2dConfig({
    styles: [
      {
        ...builtin,
        name: '自定义锅炉',
      },
      {
        id: 'custom-1',
        name: '自建仪表',
        size: { w: 120, h: 80 },
        ports: [
          {
            id: 'p1',
            name: '左端',
            side: 'left',
            at: { kind: 'perim', t: 0.875 },
          },
        ],
        slots: [{ key: 'flow', label: '流量', unit: 't/h' }],
        prims: [
          {
            id: 'card',
            kind: 'box',
            at: { kind: 'abs', left: 10, top: 10 },
            size: { w: 80, h: 40 },
          },
        ],
        variants: [{ id: 'v1', when: { kind: 'status', in: ['alarm'] } }],
      },
    ],
    nodes: [{ id: 'n1', styleId: 'custom-1' }],
  })
}

function mountStudio(
  styleId = 'custom-1',
  selectedPrim = '',
  config = makeConfig(),
) {
  return mount(Twin2dStyleStudio, {
    props: {
      config,
      styleId,
      selectedPrim,
    },
  })
}

function lastChange(wrapper: ReturnType<typeof mountStudio>): Twin2dConfig {
  const events = wrapper.emitted('change')
  const last = events?.at(-1)?.[0] as Twin2dConfig | undefined
  if (last === undefined) throw new Error('工作台未抛出 change')
  return last
}

function lastMerge(wrapper: ReturnType<typeof mountStudio>): Twin2dConfig {
  const events = wrapper.emitted('merge')
  const last = events?.at(-1)?.[0] as Twin2dConfig | undefined
  if (last === undefined) throw new Error('工作台未抛出 merge')
  return last
}

function styleOf(config: Twin2dConfig, id = 'custom-1'): Twin2dNodeStyle {
  const found = config.styles.find((s) => s.id === id)
  if (found === undefined) throw new Error(`找不到样式 ${id}`)
  return found
}

describe('Twin2dStyleStudio 页内全宽样式工作台', () => {
  it('样式不存在时显示空态，点返回按钮可退出工作台', async () => {
    const wrapper = mountStudio('missing-id')

    expect(wrapper.find('[data-test="style-studio-empty"]').exists()).toBe(true)
    await wrapper.get('[data-test="style-studio-close"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('顶栏展示来源、引用计数，支持覆盖内置的恢复键与画布视图切换键', async () => {
    const builtinId = TWIN_2D_BUILTIN_NODE_STYLES[0]?.id ?? ''
    const wrapper = mountStudio(builtinId)

    expect(wrapper.get('[data-test="style-studio-bar"]').text()).toContain(
      '覆盖内置',
    )
    await wrapper.get('[data-test="style-studio-restore"]').trigger('click')
    expect(lastChange(wrapper).styles.some((s) => s.id === builtinId)).toBe(
      false,
    )

    await wrapper.get('[data-test="studio-toggle-outline"]').trigger('click')
    expect(wrapper.find('[data-test="studio-outline-svg"]').exists()).toBe(
      false,
    )

    await wrapper.get('[data-test="studio-toggle-checker"]').trigger('click')
    expect(
      wrapper.get('[data-test="style-studio-canvas"]').classes(),
    ).toContain('t2sc-root--checker')
  })

  it('右侧默认展示样式全局检查器，可切换四档连接轮廓与编辑基础信息', async () => {
    const wrapper = mountStudio()

    expect(wrapper.find('[data-test="studio-insp-root"]').exists()).toBe(true)

    await wrapper.get('[data-test="studio-outline-ellipse"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).outline).toMatchObject({
      kind: 'ellipse',
    })

    await wrapper.get('[data-test="studio-outline-capsule"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).outline).toMatchObject({
      kind: 'capsule',
    })
  })

  it('左侧四标签（图层 / 引脚 / 槽位 / 变体）驱动右侧上下文检查器并支持快捷操作', async () => {
    const wrapper = mountStudio()
    const tabBtns = wrapper
      .get('[data-test="studio-left-tabs"]')
      .findAll('button')

    // 切到引脚页
    await tabBtns.find((b) => b.text().includes('引脚'))?.trigger('click')
    await wrapper.get('[data-test="studio-port-pick-p1"]').trigger('click')
    expect(wrapper.find('[data-test="studio-insp-port"]').exists()).toBe(true)

    await wrapper.get('[data-test="studio-port-preset-top"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).ports[0]?.side).toBe('top')

    await wrapper.get('[data-test="studio-port-add"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).ports).toHaveLength(2)

    await wrapper.get('[data-test="studio-port-remove-p1"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).ports).toHaveLength(0)

    // 切到槽位页
    await tabBtns.find((b) => b.text().includes('槽位'))?.trigger('click')
    await wrapper.get('[data-test="studio-slot-pick-flow"]').trigger('click')
    expect(wrapper.find('[data-test="studio-insp-slot"]').exists()).toBe(true)

    await wrapper.get('[data-test="studio-slot-add"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).slots).toHaveLength(2)

    await wrapper.get('[data-test="studio-slot-remove-flow"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).slots).toHaveLength(0)

    // 切到变体页
    await tabBtns.find((b) => b.text().includes('变体'))?.trigger('click')
    await wrapper.get('[data-test="studio-variant-pick-v1"]').trigger('click')
    expect(wrapper.find('[data-test="studio-insp-variant"]').exists()).toBe(
      true,
    )

    await wrapper.get('[data-test="studio-variant-add"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).variants).toHaveLength(2)

    await wrapper.get('[data-test="studio-variant-remove-v1"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).variants).toHaveLength(0)

    // 返回整体样式检查器
    await wrapper.get('[data-test="studio-insp-back-root"]').trigger('click')
    expect(wrapper.find('[data-test="studio-insp-root"]').exists()).toBe(true)
  })

  it('选中图元后右侧切到图元检查器，且方向键微调与 Delete 删除只作用于工作台选中目标', async () => {
    const wrapper = mountStudio('custom-1', 'card')

    expect(wrapper.find('[data-test="studio-insp-prim"]').exists()).toBe(true)

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    expect(styleOf(lastMerge(wrapper)).prims[0]?.at).toMatchObject({
      kind: 'abs',
      left: 11,
    })

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Delete',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    expect(styleOf(lastChange(wrapper)).prims).toHaveLength(0)
    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual([''])
  })

  it('未选中图元（焦点在样式根）时按方向键与 Delete 不修改任何图元', async () => {
    const wrapper = mountStudio('custom-1', '')

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      }),
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Delete',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('右侧检查器支持编辑样式基础字段、圆角轮廓、图元/引脚/槽位/变体及删除动作', async () => {
    const config = makeConfig()
    const custom = styleOf(config)
    const configWithTwoVariants = normalizeTwin2dConfig({
      ...config,
      styles: [
        ...config.styles.filter((s) => s.id !== 'custom-1'),
        {
          ...custom,
          outline: { kind: 'round', r: 8 },
          variants: [
            { id: 'v1', when: { kind: 'status', in: ['alarm'] } },
            { id: 'v2', when: { kind: 'status', in: ['warning'] } },
          ],
        },
      ],
    })
    const wrapper = mountStudio('custom-1', '', configWithTwoVariants)

    // 样式根属性：名称、分类、宽高、圆角、状态、强调色
    await wrapper
      .get('input[data-test="studio-style-name"]')
      .setValue('新仪表名')
    expect(styleOf(lastMerge(wrapper)).name).toBe('新仪表名')
    await wrapper
      .get('input[data-test="studio-style-category"]')
      .setValue('sensor')
    expect(styleOf(lastMerge(wrapper)).category).toBe('sensor')
    const numByTest = (test: string) =>
      wrapper
        .findAllComponents(DtNumberInput)
        .find(
          (c) =>
            c.attributes('data-test') === test ||
            c.find(`[data-test="${test}"]`).exists(),
        )
    numByTest('studio-style-w')?.vm.$emit('update:modelValue', 160)
    await nextTick()
    expect(styleOf(lastMerge(wrapper)).size.w).toBe(160)
    numByTest('studio-style-h')?.vm.$emit('update:modelValue', 96)
    await nextTick()
    expect(styleOf(lastMerge(wrapper)).size.h).toBe(96)
    numByTest('studio-outline-r')?.vm.$emit('update:modelValue', 14)
    await nextTick()
    expect(styleOf(lastMerge(wrapper)).outline.r).toBe(14)
    wrapper
      .findAllComponents(DtSelect)
      .find((c) => c.attributes('data-test') === 'studio-style-status')
      ?.vm.$emit('update:modelValue', 'warning')
    await nextTick()
    expect(styleOf(lastChange(wrapper)).defaultStatus).toBe('warning')
    wrapper.getComponent(ColorField).vm.$emit('update:modelValue', '#ff6600')
    await nextTick()
    expect(styleOf(lastMerge(wrapper)).accent).toBe('#ff6600')

    // 底部快捷添加图元 + 图元属性复制/删除按钮
    await wrapper.get('[data-test="studio-dock-add-txt"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).prims).toHaveLength(2)

    await wrapper.setProps({ selectedPrim: 'card' })
    await nextTick()
    await wrapper.get('[data-test="studio-insp-copy-prim"]').trigger('click')
    expect(wrapper.emitted('copyPrim')).toHaveLength(1)
    wrapper.getComponent(PrimFields).vm.$emit('update:modelValue', {
      ...styleOf(configWithTwoVariants).prims[0],
      hidden: true,
    })
    await nextTick()
    expect(styleOf(lastMerge(wrapper)).prims[0]?.hidden).toBe(true)
    await wrapper.get('[data-test="studio-insp-remove-prim"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).prims).toHaveLength(0)

    // 左栏引脚页：点「画布点选」进入 add-port 模式，按 Escape 退出回 select；单引脚编辑与删除
    const tabBtns = wrapper
      .get('[data-test="studio-left-tabs"]')
      .findAll('button')
    await tabBtns.find((b) => b.text().includes('引脚'))?.trigger('click')
    await wrapper.get('[data-test="studio-port-place"]').trigger('click')
    expect(
      wrapper.get('[data-test="style-studio-canvas"]').classes(),
    ).toContain('t2sc-root--add-port')
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )
    await nextTick()
    expect(
      wrapper.get('[data-test="style-studio-canvas"]').classes(),
    ).not.toContain('t2sc-root--add-port')

    await wrapper.get('[data-test="studio-port-pick-p1"]').trigger('click')
    wrapper
      .getComponent(PortList)
      .vm.$emit('update:modelValue', [
        { ...styleOf(configWithTwoVariants).ports[0], name: '改名引脚' },
      ])
    await nextTick()
    expect(styleOf(lastMerge(wrapper)).ports[0]?.name).toBe('改名引脚')
    wrapper.getComponent(PortList).vm.$emit('update:modelValue', [])
    await nextTick()
    expect(styleOf(lastChange(wrapper)).ports).toHaveLength(0)

    // 左栏槽位页：编辑单个槽位并删除
    await tabBtns.find((b) => b.text().includes('槽位'))?.trigger('click')
    await wrapper.get('[data-test="studio-slot-pick-flow"]').trigger('click')
    wrapper
      .getComponent(SlotList)
      .vm.$emit('update:modelValue', [
        { ...styleOf(configWithTwoVariants).slots[0], label: '改名流量' },
      ])
    await nextTick()
    expect(styleOf(lastMerge(wrapper)).slots[0]?.label).toBe('改名流量')
    wrapper.getComponent(SlotList).vm.$emit('update:modelValue', [])
    await nextTick()
    expect(styleOf(lastChange(wrapper)).slots).toHaveLength(0)

    // 左栏变体页：调整顺序、编辑变体并通过右栏头删除
    await tabBtns.find((b) => b.text().includes('变体'))?.trigger('click')
    await wrapper.get('[data-test="studio-variant-down-v1"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).variants.map((v) => v.id)).toEqual([
      'v2',
      'v1',
    ])
    await wrapper.get('[data-test="studio-variant-up-v2"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).variants.map((v) => v.id)).toEqual([
      'v2',
      'v1',
    ])
    await wrapper.get('[data-test="studio-variant-pick-v1"]').trigger('click')
    wrapper.getComponent(VariantFields).vm.$emit('update:modelValue', {
      ...styleOf(configWithTwoVariants).variants[0],
      when: { kind: 'status', in: ['offline'] },
    })
    await nextTick()
    expect(styleOf(lastMerge(wrapper)).variants[0]?.when).toEqual({
      kind: 'status',
      in: ['offline'],
    })
    await wrapper
      .get('[data-test="studio-insp-remove-variant"]')
      .trigger('click')
    expect(styleOf(lastChange(wrapper)).variants).toHaveLength(1)
  })

  it('支持工作台快捷键（撤销/重做/保存/复制/剪切/粘贴/再制）、网格开关与切换样式复位', async () => {
    const wrapper = mountStudio('custom-1', 'card')
    const mod = (key: string, shiftKey = false) =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          ctrlKey: true,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      )
    mod('z')
    mod('z', true)
    mod('s')
    mod('c')
    mod('v')
    mod('d')
    mod('x')
    await nextTick()
    expect(wrapper.emitted('undo')).toHaveLength(1)
    expect(wrapper.emitted('redo')).toHaveLength(1)
    expect(wrapper.emitted('save')).toHaveLength(1)
    expect((wrapper.emitted('copyPrim') ?? []).length).toBeGreaterThanOrEqual(3)
    expect((wrapper.emitted('pastePrim') ?? []).length).toBeGreaterThanOrEqual(
      2,
    )

    await wrapper.get('[data-test="studio-toggle-grid"]').trigger('click')
    expect(
      wrapper.get('[data-test="style-studio-canvas"]').classes(),
    ).not.toContain('t2sc-root--grid')

    await wrapper.setProps({
      styleId: TWIN_2D_BUILTIN_NODE_STYLES[0]?.id ?? 'custom-1',
    })
    await nextTick()
    expect(wrapper.find('[data-test="studio-insp-root"]').exists()).toBe(true)
  })

  it('空引脚、空槽位与空变体时左栏各页展示空态，点整样式卡回到根检视', async () => {
    const emptyConfig = normalizeTwin2dConfig({
      styles: [{ id: 'bare', name: '空白样式' }],
    })
    const wrapper = mountStudio('bare', '', emptyConfig)
    const tabBtns = wrapper
      .get('[data-test="studio-left-tabs"]')
      .findAll('button')

    await wrapper.get('[data-test="studio-pick-root"]').trigger('click')
    expect(wrapper.find('[data-test="studio-insp-root"]').exists()).toBe(true)

    await tabBtns.find((b) => b.text().includes('引脚'))?.trigger('click')
    expect(wrapper.find('[data-test="studio-ports-empty"]').exists()).toBe(true)

    await tabBtns.find((b) => b.text().includes('槽位'))?.trigger('click')
    expect(wrapper.find('[data-test="studio-slots-empty"]').exists()).toBe(true)

    await tabBtns.find((b) => b.text().includes('变体'))?.trigger('click')
    expect(wrapper.find('[data-test="studio-variants-empty"]').exists()).toBe(
      true,
    )
  })

  it('状态变体所见即所得录制模式：仅写入最小差异补丁、不修改基准图元，并支持重置与快捷新建', async () => {
    const initial = makeConfig()
    const wrapper = mountStudio('custom-1', '', initial)

    // 点击顶栏变体胶囊进入录制模式
    await wrapper.get('[data-test="studio-variant-pill-v1"]').trigger('click')
    expect(wrapper.find('[data-test="studio-recording-banner"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="studio-insp-rec-root"]').exists()).toBe(
      true,
    )

    // 选中图元后通过右侧 PrimFields 修改，只写入 v1.patch.card，基准 prims[0] 不变
    await wrapper.setProps({ selectedPrim: 'card' })
    await nextTick()
    expect(wrapper.find('[data-test="studio-rec-prim-bar"]').exists()).toBe(
      true,
    )

    const baseCard = styleOf(initial).prims[0]
    if (baseCard === undefined || baseCard.kind !== 'box') {
      throw new Error('缺少 card 图元')
    }
    wrapper
      .getComponent(PrimFields)
      .vm.$emit('update:modelValue', { ...baseCard, opacity: 0.45 })
    await nextTick()
    const afterEdit = lastMerge(wrapper)
    expect(styleOf(afterEdit).prims[0]?.opacity).toBe(1)
    expect(styleOf(afterEdit).variants[0]?.patch.card).toEqual({
      opacity: 0.45,
    })

    // 同步配置后验证：方向键微调写进补丁、Delete 被保护、一键重置清除补丁
    await wrapper.setProps({ config: afterEdit })
    await nextTick()
    expect(wrapper.find('[data-test="prim-patched-card"]').exists()).toBe(true)

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    const afterNudge = lastMerge(wrapper)
    expect(styleOf(afterNudge).prims[0]?.at).toMatchObject({
      kind: 'abs',
      left: 10,
      top: 10,
    })
    expect(styleOf(afterNudge).variants[0]?.patch.card?.at).toMatchObject({
      kind: 'abs',
      left: 11,
    })

    const changesBeforeDelete = wrapper.emitted('change')?.length ?? 0
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Delete',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    expect(wrapper.emitted('change')?.length ?? 0).toBe(changesBeforeDelete)

    await wrapper.get('[data-test="studio-rec-reset-prim"]').trigger('click')
    expect(styleOf(lastChange(wrapper)).variants[0]?.patch.card).toBeUndefined()

    // 退出录制后再按预置新建变体并自动进入录制
    await wrapper.get('[data-test="studio-recording-exit"]').trigger('click')
    expect(wrapper.find('[data-test="studio-recording-banner"]').exists()).toBe(
      false,
    )

    wrapper
      .findAllComponents(DtSelect)
      .find((c) => c.attributes('data-test') === 'studio-variant-preset')
      ?.vm.$emit('update:modelValue', 'hover')
    await nextTick()
    const afterPreset = lastChange(wrapper)
    expect(styleOf(afterPreset).variants).toHaveLength(2)
    await wrapper.setProps({ config: afterPreset })
    await nextTick()
    expect(wrapper.find('[data-test="studio-recording-banner"]').exists()).toBe(
      true,
    )
  })

  it('录制模式下画布提交、根面板跳转/重置、左栏录制键与 Escape 退出均正确闭环', async () => {
    const initial = makeConfig()
    const wrapper = mountStudio('custom-1', '', initial)

    // 左栏变体页一键进入录制
    const tabBtns = wrapper
      .get('[data-test="studio-left-tabs"]')
      .findAll('button')
    await tabBtns.find((b) => b.text().includes('变体'))?.trigger('click')
    await wrapper.get('[data-test="studio-variant-record-v1"]').trigger('click')
    expect(wrapper.find('[data-test="studio-insp-rec-root"]').exists()).toBe(
      true,
    )

    // 画布直操提交：图元位移写进 v1.patch，基准 prims 保持原位
    const baseStyle = styleOf(initial)
    const movedPrims = baseStyle.prims.map((p) =>
      p.id === 'card' && p.at.kind === 'abs'
        ? { ...p, at: { ...p.at, left: 40, top: 20 } }
        : p,
    )
    wrapper
      .getComponent(StyleStudioCanvas)
      .vm.$emit('commitStyle', { ...baseStyle, prims: movedPrims })
    await nextTick()
    const afterDrag = lastChange(wrapper)
    expect(styleOf(afterDrag).prims[0]?.at).toMatchObject({
      kind: 'abs',
      left: 10,
      top: 10,
    })
    expect(styleOf(afterDrag).variants[0]?.patch.card?.at).toMatchObject({
      kind: 'abs',
      left: 40,
      top: 20,
    })

    // 根面板展示已覆盖图元，支持跳转图元与单行重置
    await wrapper.setProps({ config: afterDrag })
    await nextTick()
    await wrapper.get('[data-test="studio-rec-jump-card"]').trigger('click')
    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual(['card'])

    await wrapper.get('[data-test="studio-insp-back-root"]').trigger('click')
    await wrapper.get('[data-test="studio-rec-reset-card"]').trigger('click')
    expect(styleOf(lastMerge(wrapper)).variants[0]?.patch.card).toBeUndefined()

    // Escape 在根焦点退出录制模式
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    expect(wrapper.find('[data-test="studio-recording-banner"]').exists()).toBe(
      false,
    )
  })

  it('矢量图元支持画布交互取点、撤销上一点与 Enter 结束，并支持工作台快捷单键与速查弹窗', async () => {
    const vecConfig = normalizeTwin2dConfig({
      styles: [
        {
          id: 'vec-st',
          name: '矢量测试',
          size: { w: 100, h: 100 },
          prims: [
            {
              id: 'p-vec',
              kind: 'vec',
              coord: 'unit',
              at: { kind: 'abs', left: 0, top: 0 },
              size: { w: 100, h: 100 },
              shape: {
                kind: 'poly',
                points: [
                  [0, 1],
                  [1, 1],
                ],
                closed: false,
              },
            },
            { id: 'p-top', kind: 'box' },
          ],
          variants: [{ id: 'v1', when: { kind: 'status', in: ['alarm'] } }],
        },
      ],
    })
    const wrapper = mount(Twin2dStyleStudio, {
      props: { config: vecConfig, styleId: 'vec-st', selectedPrim: 'p-vec' },
      global: { stubs: { Teleport: true } },
    })

    // 点击「在画布上取点」进入取点模式并依次落点
    await wrapper.get('[data-test="geometry-pick"]').trigger('click')
    expect(wrapper.find('[data-test="studio-vec-pick-done"]').exists()).toBe(
      true,
    )
    const canvasComp = wrapper.getComponent(StyleStudioCanvas)
    canvasComp.vm.$emit('pickVecPoint', { x: 10, y: 20 }, true)
    canvasComp.vm.$emit('pickVecPoint', { x: 80, y: 60 }, true)
    await nextTick()
    const afterPick = styleOf(lastMerge(wrapper), 'vec-st').prims[0]
    expect(
      afterPick?.kind === 'vec' &&
        afterPick.shape.kind === 'poly' &&
        afterPick.shape.points.length,
    ).toBe(2)

    await wrapper.get('[data-test="studio-vec-pick-undo"]').trigger('click')
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    )
    await nextTick()
    expect(wrapper.find('[data-test="studio-vec-pick-done"]').exists()).toBe(
      false,
    )

    // 工作台专属单键快捷键：H 切换显隐、]、G、O、P、V、+、-、0、?
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'h', bubbles: true }),
    )
    await nextTick()
    expect(styleOf(lastChange(wrapper), 'vec-st').prims[0]?.hidden).toBe(true)

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: ']', bubbles: true }),
    )
    await nextTick()
    expect(styleOf(lastChange(wrapper), 'vec-st').prims[1]?.id).toBe('p-vec')

    for (const key of ['+', '-', '0', 'g', 'o', 'p', 'v', '?']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    }
    await nextTick()
    expect(wrapper.find('[data-test="studio-shortcut-help"]').exists()).toBe(
      true,
    )
  })
})
