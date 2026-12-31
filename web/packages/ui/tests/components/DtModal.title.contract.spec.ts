/** @fileoverview DtModal 标题两行截断样式与悬浮全名提示契约测试。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mount } from '@vue/test-utils'
import { compileString } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

import DtModal from '../../src/components/DtModal/DtModal.vue'

// DtModal 组件源码路径
const COMPONENT = join(
  process.cwd(),
  'packages',
  'ui',
  'src',
  'components',
  'DtModal',
  'DtModal.vue',
)
const SOURCE = readFileSync(COMPONENT, 'utf8') // 组件源码内容
const STYLE = /<style scoped lang="scss">([\s\S]*?)<\/style>/.exec(SOURCE)?.[1] // 组件局部 SCSS 内容
if (!STYLE) throw new Error('DtModal 的 scoped SCSS 块没了')
const CSS = compileString(STYLE, { url: pathToFileURL(COMPONENT) }).css // 编译后的 CSS 文本

/**
 * 提取指定 CSS 选择器的声明体。
 * @param selector 目标 CSS 选择器
 */
function ruleBody(selector: string): string {
  const start = CSS.indexOf(`${selector} {`)
  if (start < 0) return ''
  const open = CSS.indexOf('{', start)
  return CSS.slice(open + 1, CSS.indexOf('}', open))
}

/** 验证弹窗标题的截断样式与完整标题提示。 */
describe('DtModal 标题', () => {
  /** 验证标题样式限制最多显示两行并溢出隐藏。 */
  it('超过两行截成省略号', () => {
    const body = ruleBody('.dt-modal__title')
    expect(body).toMatch(/-webkit-line-clamp:\s*2/)
    expect(body).toMatch(/overflow:\s*hidden/)
  })

  /** 验证完整标题文案设置在 title 属性上供悬浮查看。 */
  it('全名挂在标题的悬浮提示上', () => {
    const name = '一号车间-喷涂线-超长素材名称用于检验标题截断.glb'
    const wrapper = mount(DtModal, {
      props: { modelValue: true, title: name },
      attachTo: document.body,
    })
    const title = document.body.querySelector('.dt-modal__title')
    expect(title?.getAttribute('title')).toBe(name)
    wrapper.unmount()
  })
})
