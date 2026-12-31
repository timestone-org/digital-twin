/** @fileoverview 节点根样式覆盖编辑组件契约测试，覆盖六项覆盖开关、取值校验、辅助提示与失焦事件。 */
import type { Twin2dRootPatch } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import RootPatchFields from '@/pages/Twin2dEditor/components/inspector/prim/RootPatchFields.vue'

/**
 * 挂载节点根覆盖编辑组件。
 * @param modelValue 初始根样式补丁对象
 */
function mountFields(modelValue: Twin2dRootPatch = {}) {
  return mount(RootPatchFields, { props: { modelValue } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 获取组件最近一次向外写回的根样式补丁。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dRootPatch {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回根覆盖')
  return events[events.length - 1]?.[0] as Twin2dRootPatch
}

// 六格各自的开关测试标识与对应的补丁字段名
const CELLS = [
  { test: 'root-lift-on', key: 'lift' },
  { test: 'root-scale-on', key: 'scale' },
  { test: 'root-z-on', key: 'z' },
  { test: 'root-border-on', key: 'borderColor' },
  { test: 'root-accent-on', key: 'accent' },
  { test: 'root-shadows-on', key: 'shadows' },
] as const

/** 验证根覆盖六项开关与键增删契约。 */
describe('开关', () => {
  /** 验证六个覆盖项开关全部渲染。 */
  it('六格一格不少', () => {
    const wrapper = mountFields()

    for (const cell of CELLS) {
      expect(
        wrapper.find(`[data-test="${cell.test}"]`).exists(),
        cell.key,
      ).toBe(true)
    }
  })

  /** 验证开启覆盖项会将对应键写入补丁。 */
  it('打开一格就把那个键写进补丁', async () => {
    for (const cell of CELLS) {
      const wrapper = mountFields()

      await wrapper.find(`[data-test="${cell.test}"] input`).setValue(true)

      expect(cell.key in lastWrite(wrapper), cell.key).toBe(true)
    }
  })

  /** 验证关闭覆盖项会从补丁中移除对应键。 */
  it('关掉一格写的是删键', async () => {
    const full: Twin2dRootPatch = {
      lift: 3,
      scale: 1.02,
      z: 30,
      borderColor: 'red',
      accent: 'blue',
      shadows: [],
    }

    for (const cell of CELLS) {
      const wrapper = mountFields(full)

      await wrapper.find(`[data-test="${cell.test}"] input`).setValue(false)

      expect(cell.key in lastWrite(wrapper), cell.key).toBe(false)
    }
  })

  /** 验证未开启的覆盖项不渲染输入控件。 */
  it('没打开的格子不摆控件', () => {
    const wrapper = mountFields()

    expect(wrapper.find('[data-test="root-lift"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="root-shadows"]').exists()).toBe(false)
  })
})

/** 验证根覆盖各项取值范围、消毒与说明提示契约。 */
describe('取值', () => {
  /** 验证抬升距离与层号均支持正负值写回。 */
  it('抬升与层号可正可负', async () => {
    const wrapper = mountFields({ lift: 3, z: 30 })

    await wrapper.find('[data-test="root-lift"]').setValue('-2')
    expect(lastWrite(wrapper).lift).toBe(-2)

    await wrapper.find('[data-test="root-z"]').setValue('-1')
    expect(lastWrite(wrapper).z).toBe(-1)
  })

  /** 验证等比缩放会被限制为正数。 */
  it('等比缩放夹在正数', async () => {
    const wrapper = mountFields({ scale: 1.02 })

    await wrapper.find('[data-test="root-scale"]').setValue('0')

    expect(lastWrite(wrapper).scale).toBeGreaterThan(0)
  })

  /** 验证非法外链颜色值会被回落为安全颜色。 */
  it('两处颜色经消毒', async () => {
    const wrapper = mountFields({ borderColor: 'red' })

    await wrapper
      .find('[data-test="root-border"] .dt-color__text input')
      .setValue('url(a.png)')

    expect(lastWrite(wrapper).borderColor).toBe('currentColor')
  })

  /** 验证阴影列表修改会整表写回。 */
  it('阴影表整份换', async () => {
    const wrapper = mountFields({ shadows: [] })

    await wrapper
      .find('[data-test="root-shadows"] [data-test="shadow-add"]')
      .trigger('click')

    expect(lastWrite(wrapper).shadows).toHaveLength(1)
  })

  /** 验证空阴影列表时展示透明阴影用法说明。 */
  it('阴影空表那一句说明摆在面上', () => {
    expect(mountFields({ shadows: [] }).text()).toContain('设置透明阴影')
  })

  /** 验证抬升与缩放同时配置时展示参数说明。 */
  it('抬升与缩放是一条位移上两段这件事写在面上', () => {
    expect(mountFields({ lift: 3 }).text()).toContain('分别设置两个参数')
  })
})

/** 验证编辑失焦事件的透传契约。 */
describe('合并撤销的出口', () => {
  /** 验证输入项失焦会向外发出一次 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountFields({ lift: 3 })

    await wrapper.find('[data-test="root-lift"]').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
