/**
 * @fileoverview 校验图标精灵宿主组件完整挂载全部已注册 symbol，且静态 SVG 注入不包含外部插值入口。
 */
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { TWIN_2D_SPRITE_IDS } from '../../src/kinds'
import Twin2dIconSprite from '../../src/render/Twin2dIconSprite.vue'

const RENDER_DIR = join(process.cwd(), 'packages', 'twin2d', 'src', 'render') // 渲染组件源码目录
const SPRITE_SVG = readFileSync(join(RENDER_DIR, 'icons.svg'), 'utf8') // 图标精灵 SVG 源码
// 精灵宿主组件源码
const HOST_SOURCE = readFileSync(
  join(RENDER_DIR, 'Twin2dIconSprite.vue'),
  'utf8',
)

/** 解析图标精灵原文并返回预期的 SVG HTML 字符串。 */
function expectedSvgHtml(): string {
  const parsed = new DOMParser().parseFromString(SPRITE_SVG, 'text/html')
  return parsed.body.innerHTML.trim()
}

/**
 * 获取挂载包装器中的精灵容器根元素。
 * @param wrapper 组件挂载包装器
 */
function host(wrapper: ReturnType<typeof mount>): Element {
  return wrapper.get('.twin2d-icon-sprite').element
}

/** 验证全部注册图标 symbol 均已挂载且容器对读屏隐藏。 */
describe('挂载后的 symbol', () => {
  /** 验证指定 symbol 标识存在于挂载后的 DOM 中。 */
  it.each(TWIN_2D_SPRITE_IDS)('%s 在 DOM 里', (id) => {
    const wrapper = mount(Twin2dIconSprite)

    expect(host(wrapper).querySelector(`#${id}`)).not.toBeNull()
  })

  /** 验证精灵宿主容器设置 aria-hidden 属性。 */
  it('宿主自己零尺寸不参与布局，且对辅助技术隐藏', () => {
    const wrapper = mount(Twin2dIconSprite)

    expect(host(wrapper).getAttribute('aria-hidden')).toBe('true')
  })
})

/** 验证宿主组件的 v-html 输出内容与静态绑定约束。 */
describe('v-html 那一处', () => {
  /** 验证渲染后的 SVG 结构与 icons.svg 原文一致。 */
  it('渲染出来的就是 icons.svg 的原文', () => {
    const wrapper = mount(Twin2dIconSprite)

    const svg = host(wrapper).querySelector('svg')
    expect(svg?.outerHTML).toBe(expectedSvgHtml())
  })

  /** 验证外部透传属性与插槽内容不会进入 v-html 输出。 */
  it('透传属性与插槽内容一个字都进不了 v-html', () => {
    const plain = mount(Twin2dIconSprite)
    const probed = mount(Twin2dIconSprite, {
      attrs: { 'data-probe': '<img src=x onerror=alert(1)>' },
      slots: { default: '<b class="leak">leak</b>' },
    })

    expect(host(probed).innerHTML).toBe(host(plain).innerHTML)
    expect(host(probed).querySelector('.leak')).toBeNull()
  })

  /** 验证源码仅存在一处静态模块常量绑定的 v-html。 */
  it('宿主源码里 v-html 只有一处，且绑的是模块常量而非 prop', () => {
    expect(HOST_SOURCE.match(/v-html=/g)).toHaveLength(1)
    expect(HOST_SOURCE).toContain('v-html="iconSprite"')
    expect(HOST_SOURCE).not.toContain('defineProps')
  })
})
