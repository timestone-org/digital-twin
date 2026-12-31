/**
 * @fileoverview 验证漫游检查器的空态引导、轨迹站点增删调序、秒与毫秒换算及预览控制契约。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinCamera, TwinRoamTour } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import RoamTourInspector from '@/pages/TwinEditor/components/inspector/RoamTourInspector.vue'

// 测试用基准配置
const CONFIG = normalizeTwinConfig({
  cameras: [
    { id: 'c1', name: '全景', position: [10, 0, 0] },
    { id: 'c2', name: '俯视', position: [0, 10, 0] },
    { id: 'c3', name: '', position: [0, 0, 10] },
  ],
})

const CAMERAS: readonly TwinCamera[] = CONFIG.cameras // 测试用视点列表

/**
 * 构造归一化后的漫游配置。
 * @param over 需要覆盖的漫游字段
 */
function makeTour(over: Record<string, unknown> = {}): TwinRoamTour {
  return normalizeTwinConfig({ roamTour: { enabled: true, ...over } }).roamTour
}

/**
 * 挂载漫游检查器组件。
 * @param modelValue 初始漫游配置
 * @param cameras 可选的视点列表
 */
function mountInspector(
  modelValue: TwinRoamTour = makeTour(),
  cameras: readonly TwinCamera[] = CAMERAS,
) {
  return mount(RoamTourInspector, {
    props: { modelValue, cameras, previewing: false },
  })
}

/** 漫游检查器组件包装器类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 读取最后一次写回的漫游配置。
 * @param wrapper 组件包装器
 */
function lastTour(wrapper: Wrapper): TwinRoamTour {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回漫游配置')
  return events[events.length - 1]?.[0] as TwinRoamTour
}

/**
 * 按按钮文案查找按钮包装器。
 * @param wrapper 组件包装器
 * @param text 按钮文案
 */
function buttonByText(wrapper: Wrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text() === text)
  if (!found) throw new Error(`没有「${text}」按钮`)
  return found
}

/**
 * 按无障碍标签查找图标按钮。
 * @param wrapper 组件包装器
 * @param label 按钮无障碍标签
 */
function iconButton(wrapper: Wrapper, label: string) {
  const found = wrapper.find(`button[aria-label="${label}"]`)
  if (!found.exists()) throw new Error(`没有「${label}」`)
  return found
}

/**
 * 按字段文案查找对应的数字输入框。
 * @param wrapper 组件包装器
 * @param label 字段标签文本
 */
function numberInput(wrapper: Wrapper, label: string) {
  const field = wrapper
    .findAll('.dt-field')
    .find((item) => item.text().includes(label))
  const input = field?.find('input')
  if (!input?.exists()) throw new Error(`没有名为「${label}」的输入框`)
  return input
}

/** 验证漫游检查器空态下的引导提示契约。 */
describe('空态给下一步', () => {
  /** 验证无视点时提示先新增至少两个视点。 */
  it('一个视点都没有时告诉用户先去存机位', () => {
    const wrapper = mountInspector(makeTour(), [])

    expect(wrapper.text()).toContain('请在左侧新增至少两个视点')
  })

  /** 验证仅有一个视点时提示漫游至少需要两个视点。 */
  it('只有一个视点时说清至少要两个', () => {
    const wrapper = mountInspector(makeTour(), [CAMERAS[0] as TwinCamera])

    expect(wrapper.text()).toContain('漫游至少需要 2')
  })

  /** 验证轨迹为空时显示未配置轨迹提示。 */
  it('轨迹空着时告诉用户从下面挑', () => {
    const wrapper = mountInspector()

    expect(wrapper.text()).toContain('尚未配置轨迹')
  })
})

/** 验证漫游轨迹站点的添加、移出、排序与悬空项保留契约。 */
describe('轨迹站点', () => {
  /** 验证点击待选视点将其加入轨迹列表。 */
  it('只能从已存的视点里挑，点一下就加进轨迹', async () => {
    const wrapper = mountInspector()

    await buttonByText(wrapper, '全景').trigger('click')

    expect(lastTour(wrapper).items).toEqual(['c1'])
  })

  /** 验证已加入轨迹的视点不再出现在待选按钮中。 */
  it('已经在轨迹里的视点不再出现在待选里', () => {
    const wrapper = mountInspector(makeTour({ items: ['c1'] }))

    expect(wrapper.findAll('button').map((item) => item.text())).not.toContain(
      '全景',
    )
  })

  /** 验证上移与下移会调整轨迹站点顺序。 */
  it('上移下移换的是飞行顺序', async () => {
    const wrapper = mountInspector(makeTour({ items: ['c1', 'c2'] }))

    await iconButton(wrapper, '下移 全景').trigger('click')

    expect(lastTour(wrapper).items).toEqual(['c2', 'c1'])
  })

  /** 验证移出操作仅移除目标站点。 */
  it('移出只去掉那一站，其余顺序不动', async () => {
    const wrapper = mountInspector(makeTour({ items: ['c1', 'c2'] }))

    await iconButton(wrapper, '移出 全景').trigger('click')

    expect(lastTour(wrapper).items).toEqual(['c2'])
  })

  /** 验证调整顺序时保留指向已删除视点的悬空项。 */
  it('挪一位不会顺手清掉指向已删视点的那一项', async () => {
    const wrapper = mountInspector(makeTour({ items: ['c1', '没了', 'c2'] }))

    await iconButton(wrapper, '下移 全景').trigger('click')

    const items = lastTour(wrapper).items
    expect(items).toContain('没了')
    expect(items.indexOf('c2')).toBeLessThan(items.indexOf('c1'))
  })

  /** 验证轨迹含已删除视点时展示具体数量提示。 */
  it('轨迹里有已删视点时把条数说出来', () => {
    const wrapper = mountInspector(makeTour({ items: ['c1', '没了'] }))

    expect(wrapper.text()).toContain('有 1 个视点已删除')
  })

  /** 验证首站禁用上移且末站禁用下移。 */
  it('第一站不给上移、最后一站不给下移', () => {
    const wrapper = mountInspector(makeTour({ items: ['c1', 'c2'] }))

    expect(
      iconButton(wrapper, '上移 全景').attributes('disabled'),
    ).toBeDefined()
    expect(
      iconButton(wrapper, '下移 俯视').attributes('disabled'),
    ).toBeDefined()
  })
})

/** 验证漫游时长字段以秒展示并以毫秒写回的契约。 */
describe('时长用秒不用毫秒', () => {
  /** 验证毫秒配置按秒显示在输入框中。 */
  it('毫秒按秒显示', () => {
    const wrapper = mountInspector(makeTour({ segmentMs: 2500, pauseMs: 1000 }))

    expect(numberInput(wrapper, '每段飞行（秒）').element.value).toBe('2.5')
    expect(numberInput(wrapper, '每站停留（秒）').element.value).toBe('1')
  })

  /** 验证输入秒数失焦后换算为毫秒写回。 */
  it('填秒写回毫秒', async () => {
    const wrapper = mountInspector()
    const input = numberInput(wrapper, '每段飞行（秒）')

    await input.setValue('3')
    await input.trigger('blur')

    expect(lastTour(wrapper).segmentMs).toBe(3000)
  })

  /** 验证空闲自动播放等待时间同样按秒展示并按毫秒写回。 */
  it('闲置延时同样按秒给', async () => {
    const wrapper = mountInspector(
      makeTour({ idleAutoplay: true, idleAutoplayDelayMs: 60000 }),
    )
    const input = numberInput(wrapper, '空闲等待时间（秒）')
    expect(input.element.value).toBe('60')

    await input.setValue('30')
    await input.trigger('blur')

    expect(lastTour(wrapper).idleAutoplayDelayMs).toBe(30000)
  })

  /** 验证未开启空闲自动播放时隐藏等待时间输入框。 */
  it('没开闲置自动播时不给延时这一栏', () => {
    const wrapper = mountInspector(makeTour({ idleAutoplay: false }))

    expect(wrapper.text()).not.toContain('空闲等待时间（秒）')
  })
})

/** 验证漫游预览按钮状态与启停事件契约。 */
describe('预览漫游', () => {
  /** 验证有效站点足够时点击预览触发预览事件。 */
  it('站点够了才点得动，点了发预览', async () => {
    const wrapper = mountInspector(makeTour({ items: ['c1', 'c2'] }))
    const button = buttonByText(wrapper, '预览漫游')

    await button.trigger('click')

    expect(wrapper.emitted('preview')).toHaveLength(1)
  })

  /** 验证有效站点不足时预览按钮禁用并显示原因。 */
  it('站点不够时按钮禁用并说明原因', () => {
    const wrapper = mountInspector(makeTour({ items: ['c1'] }))

    expect(
      buttonByText(wrapper, '预览漫游').attributes('disabled'),
    ).toBeDefined()
    expect(wrapper.text()).toContain('轨迹中的有效站点少于')
  })

  /** 验证预览期间按钮切换为停止并触发停止预览事件。 */
  it('正在预览时按钮变成停止', async () => {
    const wrapper = mount(RoamTourInspector, {
      props: {
        modelValue: makeTour({ items: ['c1', 'c2'] }),
        cameras: CAMERAS,
        previewing: true,
      },
    })

    await buttonByText(wrapper, '停止预览').trigger('click')

    expect(wrapper.emitted('stopPreview')).toHaveLength(1)
  })
})

/** 验证漫游总开关与循环播放开关契约。 */
describe('开关', () => {
  /** 验证关闭漫游总开关时隐藏其余子开关。 */
  it('没启用时不显示其余开关', () => {
    const wrapper = mountInspector(makeTour({ enabled: false }))

    expect(wrapper.text()).not.toContain('打开大屏就开始飞')
  })

  /** 验证切换循环播放开关会写回对应布尔值。 */
  it('循环与控件是两个独立开关', async () => {
    const wrapper = mountInspector()
    const loop = wrapper
      .findAll('button[role="switch"]')
      .find((item) => item.text() === '循环播放')

    await loop?.trigger('click')

    expect(lastTour(wrapper).loop).toBe(false)
  })
})
