/** @fileoverview 校验取色控件的主题令牌色板数量、令牌合法性、选中态与禁用交互。 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ConfigField } from '@dt/contracts'
import { __resetConfigControls } from '@dt/modules'
import { TOKEN_CSS_VAR } from '@dt/tokens'

import { installConfigControls } from '@/features/dashboard/configControls'
import ColorControl from '@/features/dashboard/controls/ColorControl.vue'

const FIELD: ConfigField = { key: 'accent', label: '强调色', type: 'color' } // 测试用颜色字段定义

/**
 * 挂载取色控件测试实例。
 * @param value 初始颜色值
 * @param disabled 是否禁用控件
 */
function mountColor(value: unknown = '', disabled = false) {
  return mount(ColorControl, { props: { field: FIELD, value, disabled } })
}

/**
 * 读取色板各预设格子的主题令牌名称。
 * @param wrapper 组件挂载包装器
 */
function swatchNames(wrapper: ReturnType<typeof mountColor>): string[] {
  return wrapper
    .findAll('.dt-color__preset')
    .map((button) => button.attributes('aria-label') ?? '')
}

beforeEach(() => {
  __resetConfigControls()
  installConfigControls()
})

/** 主题令牌色板行为测试。 */
describe('主题令牌色板', () => {
  /** 验证色板包含八枚均已登记在 TOKEN_CSS_VAR 中的令牌。 */
  it('恰好 8 枚，且每一枚都真实存在于 TOKEN_CSS_VAR', () => {
    const swatches = swatchNames(mountColor())
    const known = new Set(Object.values(TOKEN_CSS_VAR))

    expect(swatches).toHaveLength(8)
    const stray = swatches.filter((name) => !known.has(name))
    expect(
      stray,
      `色板写了 TOKEN_CSS_VAR 之外的名字：${stray.join(', ')}`,
    ).toEqual([])
  })

  /** 验证色板覆盖主辅色、状态色与文字色三类令牌。 */
  it('主辅色、状态色与文字色三族都有代表', () => {
    const swatches = swatchNames(mountColor())

    for (const prefix of ['--accent-', '--state-', '--text-']) {
      expect(
        swatches.some((name) => name.startsWith(prefix)),
        `色板缺 ${prefix} 族`,
      ).toBe(true)
    }
  })

  /** 验证点击色板直接抛出令牌名并标记为连续输入。 */
  it('点色板落库令牌本身而不是解析色，且按连续输入抛出', async () => {
    const wrapper = mountColor('#101010')

    await wrapper.find('button[aria-label="--accent-primary"]').trigger('click')

    expect(wrapper.emitted('update')).toEqual([['--accent-primary', true]])
  })

  /** 验证当前值匹配某令牌时对应色板格呈按下状态。 */
  it('当前值就是某枚令牌时那一格按已按下标出', () => {
    const pressed = mountColor('--state-danger')
      .findAll('button[aria-pressed="true"]')
      .map((button) => button.attributes('aria-label'))

    expect(pressed).toEqual(['--state-danger'])
  })

  /** 验证控件禁用时点击色板不触发更新事件。 */
  it('禁用时点色板一笔都不抛', async () => {
    const wrapper = mountColor('', true)

    await wrapper.find('button[aria-label="--state-info"]').trigger('click')

    expect(wrapper.emitted('update')).toBeUndefined()
  })
})
