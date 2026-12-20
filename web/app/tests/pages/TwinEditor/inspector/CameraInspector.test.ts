/** @fileoverview 视点检查器的机位坐标基准、视野范围、初始视点与名称编辑测试。 */
import {
  MAX_CAMERA_FOV,
  MIN_CAMERA_FOV,
  normalizeTwinConfig,
} from '@dt/twin-config'
import type { TwinCamera } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import CameraInspector from '@/pages/TwinEditor/components/inspector/CameraInspector.vue'
import type { TwinFrameView } from '@/pages/TwinEditor/scripts/coordFrame'

// 默认模型原点坐标基准示例
const FRAME: TwinFrameView = { mode: 'model', origin: [0, 0, 0] }

/**
 * 构造测试用视点配置对象。
 * @param over 视点字段覆盖项
 */
function makeCamera(over: Record<string, unknown> = {}): TwinCamera {
  const camera = normalizeTwinConfig({
    cameras: [{ id: 'c1', name: '全景', ...over }],
  }).cameras[0]
  if (camera === undefined) throw new Error('造不出视点')
  return camera
}

/**
 * 挂载视点检查器组件。
 * @param modelValue 初始视点配置
 */
function mountCamera(modelValue: TwinCamera = makeCamera()) {
  return mount(CameraInspector, { props: { modelValue, frame: FRAME } })
}

/** 视点检查器测试挂载包装类型。 */
type Wrapper = ReturnType<typeof mountCamera>

/**
 * 读取最近一次整份写回的视点配置。
 * @param wrapper 组件挂载包装
 */
function lastCamera(wrapper: Wrapper): TwinCamera {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回视点')
  return events[events.length - 1]?.[0] as TwinCamera
}

/**
 * 按精确文案查找按钮元素。
 * @param wrapper 组件挂载包装
 * @param text 按钮文案
 */
function buttonByText(wrapper: Wrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text() === text)
  if (!found) throw new Error(`没有文案为「${text}」的按钮`)
  return found
}

/**
 * 读取指定坐标组的 X/Y/Z 输入框显示值。
 * @param wrapper 组件挂载包装
 * @param group 坐标组索引
 */
function axisValues(wrapper: Wrapper, group: number): string[] {
  return ['X', 'Y', 'Z'].map((axis) => {
    const found = wrapper.findAll(`input[aria-label="${axis}"]`)[group]
    if (!found) throw new Error(`没有第 ${group} 组的 ${axis} 输入框`)
    return (found.element as HTMLInputElement).value
  })
}

/** 验证机位与注视点坐标展示、编辑与取景事件。 */
describe('机位', () => {
  /** 验证机位与注视点分组标签均正确展示。 */
  it('两组坐标各有名字', () => {
    const wrapper = mountCamera()

    expect(wrapper.text()).toContain('相机位置')
    expect(wrapper.text()).toContain('注视点')
  })

  /** 验证机位与注视点均按当前坐标基准换算显示。 */
  it('机位与注视点都按当前基准显示读数', () => {
    const wrapper = mount(CameraInspector, {
      props: {
        modelValue: makeCamera({
          position: [12, 4, -25],
          target: [10, 0, -30],
        }),
        frame: { mode: 'center', origin: [10, 0, -30] },
      },
    })

    expect(axisValues(wrapper, 0)).toEqual(['2', '4', '5'])
    expect(axisValues(wrapper, 1)).toEqual(['0', '0', '0'])
  })

  /** 验证界面明示参数均使用三维坐标语义。 */
  it('明说它与方位角 / 俯仰角那套不通用', () => {
    const wrapper = mountCamera()

    expect(wrapper.text()).toContain('均使用三维坐标')
  })

  /** 验证修改注视点不影响机位坐标。 */
  it('位置与注视点各改各的，互不串台', async () => {
    const wrapper = mountCamera(makeCamera({ position: [1, 1, 1] }))

    const axes = wrapper.findAll('input[aria-label="X"]')
    await axes[1]?.setValue('7')

    const next = lastCamera(wrapper)
    expect(next.target).toEqual([7, 0, 0])
    expect(next.position).toEqual([1, 1, 1])
  })

  /** 验证点击使用当前机位仅抛出取景事件。 */
  it('「使用当前机位」只抛事件，取数由视口做', async () => {
    const wrapper = mountCamera()

    await buttonByText(wrapper, '使用当前机位').trigger('click')

    expect(wrapper.emitted('captureCurrent')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证视野滑块的范围约束与写回行为。 */
describe('视野', () => {
  /** 验证视野滑块上下限来自契约常量。 */
  it('区间取自契约常量，不手抄一份', () => {
    const wrapper = mountCamera()

    const slider = wrapper.find('input[type="range"]')
    expect(slider.attributes('min')).toBe(String(MIN_CAMERA_FOV))
    expect(slider.attributes('max')).toBe(String(MAX_CAMERA_FOV))
  })

  /** 验证拖动视野滑块时整份写回且不改原对象。 */
  it('拉滑块整份写回，其余字段原样带上', async () => {
    const camera = makeCamera({ target: [0, 1, 0] })
    const wrapper = mountCamera(camera)

    await wrapper.find('input[type="range"]').setValue('60')

    const next = lastCamera(wrapper)
    expect(next.fov).toBe(60)
    expect(next.target).toEqual([0, 1, 0])
    expect(camera.fov).toBe(45)
  })
})

/** 验证初始视点说明文案与整份写回。 */
describe('初始视点', () => {
  /** 验证界面提示多个初始视点时仅取首个。 */
  it('把「多个都标了只认第一个」说出来', () => {
    const wrapper = mountCamera()

    expect(wrapper.text()).toContain('使用列表中的第一个')
  })

  /** 验证设为初始视点时整份写回且不修改 props。 */
  it('标记整份写回，不就地改 props', async () => {
    const camera = makeCamera()
    const wrapper = mountCamera(camera)

    await buttonByText(wrapper, '设为初始视点').trigger('click')

    expect(lastCamera(wrapper).isDefault).toBe(true)
    expect(camera.isDefault).toBe(false)
  })
})

/** 验证视点名称修改的写回行为。 */
describe('名字', () => {
  /** 验证修改名称后整份写回视点配置。 */
  it('改名字整份写回', async () => {
    const wrapper = mountCamera()

    await wrapper.find('input[type="text"]:not([role])').setValue('俯视')

    expect(lastCamera(wrapper).name).toBe('俯视')
  })
})
