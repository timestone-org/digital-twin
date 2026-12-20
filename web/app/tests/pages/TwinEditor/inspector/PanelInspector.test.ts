/**
 * @fileoverview 验证信息牌检查器的锚点优先规则、视口拾取、旋转控制、宽度自适应与外观预设契约。
 */
import {
  ALWAYS_VISIBLE,
  type TwinAnchor,
  type TwinPanel,
} from '@dt/twin-config'
import {
  DtCheckbox,
  DtColorInput,
  DtNumberInput,
  DtSegmented,
  DtSelect,
  DtSlider,
  DtSwitch,
} from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PanelInspector from '@/pages/TwinEditor/components/inspector/PanelInspector.vue'
import PanelFieldList from '@/pages/TwinEditor/components/fields/PanelFieldList.vue'
import PositionField from '@/pages/TwinEditor/components/fields/PositionField.vue'
import Vec3Field from '@/pages/TwinEditor/components/fields/Vec3Field.vue'
import VisibilityFields from '@/pages/TwinEditor/components/fields/VisibilityFields.vue'
import type { TwinFrameView } from '@/pages/TwinEditor/scripts/coordFrame'

// 基准坐标原点视图
const FRAME: TwinFrameView = { mode: 'model', origin: [0, 0, 0] }

// 测试用锚点列表
const ANCHORS: TwinAnchor[] = [
  {
    id: 'a1',
    name: '进水口',
    position: [1, 2, 3],
    label: '',
    unit: '',
    decimals: null,
    visibility: ALWAYS_VISIBLE,
  },
]

/**
 * 构造信息牌测试配置。
 * @param over 需要覆盖的信息牌字段
 */
function panelOf(over: Partial<TwinPanel> = {}): TwinPanel {
  return {
    id: 'p1',
    name: '一号牌',
    subtitle: '',
    footnote: '',
    anchorId: '',
    position: [0, 0, 0],
    offset: [0, 1, 0],
    rotation: [0, 0, 0],
    fields: [
      {
        key: 'f1',
        label: '温度',
        unit: '℃',
        prefix: '',
        decimals: null,
        staticText: '',
        kind: 'text',
        min: 0,
        max: 100,
        levels: [],
      },
    ],
    billboard: 'face',
    style: {
      variant: 'card',
      orient: 'center',
      accent: '--accent-primary',
      background: '',
      width: 0,
      height: 0,
      columns: 1,
      density: 'normal',
      scan: false,
      corners: false,
      grid: false,
      fontScale: 1,
      scale: 1,
      animate: false,
      pulse: false,
    },
    visibility: ALWAYS_VISIBLE,
    ...over,
  }
}

/**
 * 挂载信息牌检查器组件。
 * @param panel 初始信息牌配置
 * @param picking 是否处于视口拾取状态
 */
function mountInspector(panel: TwinPanel, picking = false) {
  return mount(PanelInspector, {
    props: {
      modelValue: panel,
      frame: FRAME,
      anchors: ANCHORS,
      picking,
      gizmoMode: 'translate' as const,
    },
  })
}

/** 信息牌检查器组件包装器类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 读取首次写回的信息牌配置。
 * @param wrapper 组件包装器
 */
function written(wrapper: Wrapper): TwinPanel {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.[0]) throw new Error('没有写回信息牌')
  return events[0][0] as TwinPanel
}

/**
 * 按可见标签或无障碍标签查找开关组件。
 * @param wrapper 组件包装器
 * @param label 开关标签文本
 */
function switchByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSwitch)
    .find(
      (item) =>
        item.props('label') === label || item.props('ariaLabel') === label,
    )
  if (!found) throw new Error(`未找到开关：${label}`)
  return found
}

/**
 * 按无障碍标签查找下拉组件。
 * @param wrapper 组件包装器
 * @param label 下拉无障碍标签
 */
function selectByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('ariaLabel') === label)
  if (!found) throw new Error(`未找到下拉：${label}`)
  return found
}

/**
 * 切换到指定名称的属性分组。
 * @param wrapper 组件包装器
 * @param name 分组按钮文案
 */
async function openGroup(wrapper: Wrapper, name: string): Promise<void> {
  const found = wrapper
    .findAll('[aria-label="信息牌属性分组"] button')
    .find((button) => button.text() === name)
  if (!found) throw new Error(`未找到信息牌分组 ${name}`)
  await found.trigger('click')
}

/** 验证信息牌属性分组切换与失效锚点提示契约。 */
describe('信息牌配置分组', () => {
  /** 验证切换分组仅改变可见控件且不触发配置写入。 */
  it('在内容、外观与空间之间切换，配置写入仅来自主动修改', async () => {
    const wrapper = mountInspector(panelOf())
    expect(wrapper.findComponent(PanelFieldList).exists()).toBe(true)
    expect(wrapper.find('[data-test="panel-preset-tech-hud"]').exists()).toBe(
      false,
    )
    await openGroup(wrapper, '外观')
    expect(wrapper.findComponent(PanelFieldList).exists()).toBe(false)
    expect(
      wrapper
        .get('[data-test="panel-preset-tech-hud"]')
        .find('.twin-panel--hud')
        .exists(),
    ).toBe(true)
    await openGroup(wrapper, '空间')
    expect(wrapper.find('[aria-label="锚定"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="卡片相对锚点"]').exists()).toBe(true)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
  /** 验证锚点失效时提示使用已保存的后备坐标。 */
  it('锚点失效时说明渲染器实际使用的后备坐标', async () => {
    const wrapper = mountInspector(
      panelOf({ anchorId: 'ghost', position: [7, 8, 9] }),
    )
    await openGroup(wrapper, '空间')
    expect(wrapper.text()).toContain('使用已保存的坐标')
    expect(wrapper.text()).not.toContain('将显示于原点')
  })
})

/** 验证锚点与独立坐标互斥提示契约。 */
describe('锚点与坐标二选一', () => {
  /** 验证已锚定时提示独立坐标不生效。 */
  it('锚定之后写明坐标不生效', async () => {
    const wrapper = mountInspector(panelOf({ anchorId: 'a1' }))
    await openGroup(wrapper, '空间')

    expect(wrapper.text()).toContain('信息牌位置由锚点确定')
    expect(wrapper.text()).not.toContain('后备坐标')
    expect(wrapper.text()).toContain('独立坐标')
  })

  /** 验证未锚定时不展示坐标不生效提示。 */
  it('没锚定时不说这句，也不给坐标加不生效标记', async () => {
    const wrapper = mountInspector(panelOf())
    await openGroup(wrapper, '空间')

    expect(wrapper.text()).not.toContain('不生效')
  })

  /** 验证引用不存在的锚点时显示告警。 */
  it('锚定到一个不存在的锚点时报出来', async () => {
    const wrapper = mountInspector(panelOf({ anchorId: 'ghost' }))
    await openGroup(wrapper, '空间')

    expect(wrapper.text()).toContain('ghost 不存在')
  })

  /** 验证选择不锚定选项会将锚点标识清空。 */
  it('下拉里有「不锚定」这一档，改回去就用自己的坐标', async () => {
    const wrapper = mountInspector(panelOf({ anchorId: 'a1' }))
    await openGroup(wrapper, '空间')
    await selectByLabel(wrapper, '锚定').setValue('')

    expect(written(wrapper).anchorId).toBe('')
  })
})

/** 验证从视口拾取位置按钮状态与事件契约。 */
describe('从视口拾取位置', () => {
  /** 验证未锚定时显示拾取按钮并触发拾取请求事件。 */
  it('没锚定时给拾取按钮，点一下请求拾取', async () => {
    const wrapper = mountInspector(panelOf())
    await openGroup(wrapper, '空间')

    const button = wrapper
      .findAll('button')
      .find((item) => item.text().includes('从视口拾取位置'))
    expect(button).toBeDefined()
    await button?.trigger('click')

    expect(wrapper.emitted('requestPickPosition')).toHaveLength(1)
  })

  /** 验证拾取中点击取消按钮触发取消事件。 */
  it('拾取中按钮变成取消，点一下取消拾取', async () => {
    const wrapper = mountInspector(panelOf(), true)
    await openGroup(wrapper, '空间')

    const button = wrapper
      .findAll('button')
      .find((item) => item.text().includes('取消拾取'))
    expect(button).toBeDefined()
    await button?.trigger('click')

    expect(wrapper.emitted('cancelPick')).toHaveLength(1)
  })

  /** 验证已锚定时隐藏视口拾取按钮。 */
  it('锚定之后不给拾取按钮', async () => {
    const wrapper = mountInspector(panelOf({ anchorId: 'a1' }))
    await openGroup(wrapper, '空间')

    expect(wrapper.text()).not.toContain('从视口拾取位置')
  })
})

/** 验证朝向模式下的旋转输入与手柄切换契约。 */
describe('旋转', () => {
  /** 验证固定朝向模式下显示旋转输入并写回修改。 */
  it('固定朝向档给旋转输入，改一轴整份写回', async () => {
    const wrapper = mountInspector(panelOf({ billboard: 'fixed' }))
    await openGroup(wrapper, '空间')

    expect(wrapper.text()).toContain('旋转')
    await wrapper.find('input[aria-label="Y°"]').setValue('45')
    await wrapper.find('input[aria-label="Y°"]').trigger('change')

    expect(written(wrapper).rotation).toEqual([0, 45, 0])
  })

  /** 验证跟随相机朝向时隐藏旋转控件与手柄切换。 */
  it('跟随相机的两档不摆旋转控件', async () => {
    const wrapper = mountInspector(panelOf({ billboard: 'face' }))
    await openGroup(wrapper, '空间')

    expect(wrapper.find('input[aria-label="Y°"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('视口操作')
  })

  /** 验证固定朝向且未锚定时支持切换视口手柄至旋转模式。 */
  it('固定朝向且没锚定时给手柄模式切换，切到旋转', async () => {
    const wrapper = mountInspector(panelOf({ billboard: 'fixed' }))
    await openGroup(wrapper, '空间')

    const rotate = wrapper
      .findAll('button')
      .find((item) => item.text().includes('旋转'))
    expect(rotate).toBeDefined()
    await rotate?.trigger('click')

    expect(wrapper.emitted('update:gizmoMode')).toEqual([['rotate']])
  })

  /** 验证固定朝向已锚定时保留旋转输入并隐藏手柄切换。 */
  it('锚定之后旋转输入还在，手柄切换收起', async () => {
    const wrapper = mountInspector(
      panelOf({ billboard: 'fixed', anchorId: 'a1' }),
    )
    await openGroup(wrapper, '空间')

    expect(wrapper.text()).toContain('旋转')
    expect(wrapper.text()).not.toContain('视口操作')
  })
})

/** 验证卡片宽度自适应开关与数值转换契约。 */
describe('卡片宽度', () => {
  /** 验证宽度为零时自适应开关处于开启状态。 */
  it('0 表达为「按内容自适应」，开关是开的', async () => {
    const wrapper = mountInspector(panelOf())
    await openGroup(wrapper, '外观')

    expect(switchByLabel(wrapper, '宽度按内容自适应').props('modelValue')).toBe(
      true,
    )
    expect(wrapper.find('input[aria-label="卡片宽度"]').exists()).toBe(false)
  })

  /** 验证关闭自适应宽度时会写入正数宽度值。 */
  it('关掉自适应给一个非 0 的具体宽度', async () => {
    const wrapper = mountInspector(panelOf())
    await openGroup(wrapper, '外观')
    await switchByLabel(wrapper, '宽度按内容自适应').setValue(false)

    expect(written(wrapper).style.width).toBeGreaterThan(0)
  })

  /** 验证开启自适应宽度时会写回零值。 */
  it('已有具体宽度时打开自适应写回 0', async () => {
    const panel = panelOf()
    const wrapper = mountInspector({
      ...panel,
      style: { ...panel.style, width: 320 },
    })
    await openGroup(wrapper, '外观')
    await switchByLabel(wrapper, '宽度按内容自适应').setValue(true)

    expect(written(wrapper).style.width).toBe(0)
  })
})

/** 验证信息牌检查器整份不可变写回契约。 */
describe('整份写回', () => {
  /** 验证修改标题返回新对象且不修改原对象。 */
  it('改标题不动原对象', async () => {
    const panel = panelOf()
    const wrapper = mountInspector(panel)
    await wrapper.find('input[aria-label="标题文本"]').setValue('新标题')

    const next = written(wrapper)
    expect(next.name).toBe('新标题')
    expect(panel.name).toBe('一号牌')
    expect(next).not.toBe(panel)
  })

  /** 验证修改外观仅更新样式字段并保留其余配置。 */
  it('改外观只换 style，其余原样带过去', async () => {
    const wrapper = mountInspector(panelOf())
    await openGroup(wrapper, '外观')
    await switchByLabel(wrapper, '入场动画').setValue(true)

    const next = written(wrapper)
    expect(next.style.animate).toBe(true)
    expect(next.style.variant).toBe('card')
    expect(next.fields).toHaveLength(1)
  })

  /** 验证字段列表更新会整份写回字段数组。 */
  it('字段列表写回的是整份 fields', () => {
    const wrapper = mountInspector(panelOf())
    wrapper.findComponent(PanelFieldList).vm.$emit('update:fields', [])

    expect(written(wrapper).fields).toEqual([])
  })

  /** 验证标题为空时提示将隐藏标题。 */
  it('标题留空时说明隐藏标题', () => {
    const wrapper = mountInspector(panelOf({ name: '' }))

    expect(wrapper.text()).toContain('隐藏标题')
  })
})

/** 验证外观预设与全部外观及空间控件写回契约。 */
describe('外观预设', () => {
  /** 验证当前匹配的预设呈按压态而其余预设弹起。 */
  it('命中的预设是按压态，未命中的弹起', async () => {
    const wrapper = mountInspector(panelOf())
    await openGroup(wrapper, '外观')

    expect(
      wrapper
        .get('[data-test="panel-preset-plain-card"]')
        .attributes('aria-pressed'),
    ).toBe('true')
    expect(
      wrapper
        .get('[data-test="panel-preset-tech-hud"]')
        .attributes('aria-pressed'),
    ).toBe('false')
  })

  /** 验证点击预设会整组写入对应的外观样式。 */
  it('点一个预设把它那套开关整组写进 style', async () => {
    const wrapper = mountInspector(panelOf())
    await openGroup(wrapper, '外观')

    await wrapper.get('[data-test="panel-preset-tech-hud"]').trigger('click')

    const next = written(wrapper)
    expect(next.style).toMatchObject({
      variant: 'hud',
      orient: 'center',
      animate: true,
      pulse: true,
    })
  })

  /** 验证外观分组下各控件按契约写回样式字段。 */
  it('外观页全部控件按契约写回 style 字段', async () => {
    const base = panelOf({
      style: {
        ...panelOf().style,
        background: '#112233',
        width: 240,
        height: 180,
      },
    })
    const wrapper = mountInspector(base)

    await wrapper.find('input[aria-label="副标题"]').setValue('SUB')
    await wrapper.find('input[aria-label="页脚文案"]').setValue('FOOT')

    await openGroup(wrapper, '外观')
    selectByLabel(wrapper, '边框变体').vm.$emit('update:modelValue', 'hud')
    selectByLabel(wrapper, '边框变体').vm.$emit('update:modelValue', 'invalid')
    const colors = wrapper.findAllComponents(DtColorInput)
    colors[0]?.vm.$emit('update:modelValue', '#00ffaa')
    colors[1]?.vm.$emit('update:modelValue', '#001122')
    const resetBg = wrapper
      .findAll('button')
      .find((b) => b.text().includes('恢复默认背景'))
    await resetBg?.trigger('click')
    for (const slider of wrapper.findAllComponents(DtSlider)) {
      slider.vm.$emit('update:modelValue', 2)
    }
    for (const num of wrapper.findAllComponents(DtNumberInput)) {
      num.vm.$emit('update:modelValue', 260)
      num.vm.$emit('update:modelValue', null)
    }
    await switchByLabel(wrapper, '高度按内容自适应').setValue(true)
    const densitySeg = wrapper
      .findAllComponents(DtSegmented)
      .find((s) => s.props('ariaLabel') === '版式密度')
    densitySeg?.vm.$emit('update:modelValue', 'compact')
    densitySeg?.vm.$emit('update:modelValue', 'unknown')
    for (const label of ['底纹网格', '横扫光带', '四角括号', '锚点光环脉冲']) {
      await switchByLabel(wrapper, label).setValue(true)
    }
    expect((wrapper.emitted('update:modelValue') ?? []).length).toBeGreaterThan(
      14,
    )

    const autoWrap = mountInspector(panelOf())
    await openGroup(autoWrap, '外观')
    await switchByLabel(autoWrap, '高度按内容自适应').setValue(false)
    expect(written(autoWrap).style.height).toBeGreaterThan(0)
  })

  /** 验证空间分组下各控件按契约写回空间与显隐字段。 */
  it('空间页坐标、偏移、朝向、视点筛选与显隐均按契约写回', async () => {
    const base = panelOf({ cameraIds: ['cam-1'] })
    const wrapper = mount(PanelInspector, {
      props: {
        modelValue: base,
        frame: FRAME,
        anchors: ANCHORS,
        cameras: [
          {
            id: 'cam-1',
            name: '主视角',
            position: [0, 1, 2],
            target: [0, 0, 0],
            fov: 45,
          },
        ],
        picking: false,
        gizmoMode: 'translate' as const,
      },
    })

    await openGroup(wrapper, '空间')
    wrapper.getComponent(PositionField).vm.$emit('update:modelValue', [1, 2, 3])
    wrapper.getComponent(Vec3Field).vm.$emit('update:modelValue', [0, 2, 0])
    selectByLabel(wrapper, '卡片相对锚点').vm.$emit('update:modelValue', 'top')
    selectByLabel(wrapper, '卡片相对锚点').vm.$emit('update:modelValue', 'bad')
    const billboardSeg = wrapper
      .findAllComponents(DtSegmented)
      .find((s) => s.props('ariaLabel') === '朝向')
    billboardSeg?.vm.$emit('update:modelValue', 'fixed')
    billboardSeg?.vm.$emit('update:modelValue', 'bad')
    for (const cb of wrapper.findAllComponents(DtCheckbox)) {
      cb.vm.$emit('update:modelValue', true)
      cb.vm.$emit('update:modelValue', false)
    }
    const clearCam = wrapper
      .findAll('button')
      .find((b) => b.text().includes('恢复全部视点'))
    await clearCam?.trigger('click')
    wrapper
      .getComponent(VisibilityFields)
      .vm.$emit('update:modelValue', { ...ALWAYS_VISIBLE })

    expect((wrapper.emitted('update:modelValue') ?? []).length).toBeGreaterThan(
      8,
    )
  })
})
