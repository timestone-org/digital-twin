/** @fileoverview 验证消息提示容器在弹窗与底部避让标记显隐时的定位切换契约。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileString } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// 消息提示宿主组件文件路径
const COMPONENT = join(
  process.cwd(),
  'packages',
  'ui',
  'src',
  'components',
  'DtToastHost',
  'DtToastHost.vue',
)
const SOURCE = readFileSync(COMPONENT, 'utf8') // 组件源码文本
// 提取的组件样式源码
const STYLE = /<style scoped lang="scss">([\s\S]*?)<\/style>/.exec(SOURCE)?.[1]
if (!STYLE) throw new Error('DtToastHost 的 scoped SCSS 块没了')
// 编译后的组件样式表
const CSS = compileString(STYLE, {
  url: pathToFileURL(COMPONENT),
  loadPaths: [join(process.cwd(), 'packages', 'ui', 'src', 'styles')],
}).css

// 可见弹窗开启时的消息容器选择器
const OPEN_MODAL_SELECTOR =
  'body:has(.dt-modal:not([style*="display: none"])) .dt-toasts'
// 可见底部避让区域存在时的消息容器选择器
const AVOID_BOTTOM_SELECTOR =
  'body:has([data-dt-toast-avoid=bottom]:not([style*="display: none"])) .dt-toasts'

/**
 * 提取指定选择器对应的样式声明块。
 * @param selector 目标样式选择器
 */
function ruleBody(selector: string): string {
  for (const match of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').split(',').map((item) => item.trim())
    if (selectors.includes(selector)) return match[2] ?? ''
  }
  return ''
}

/** 校验消息提示容器在弹窗与底部避让标记显隐时的定位规则。 */
describe('消息的位置', () => {
  /** 验证无弹窗时消息容器定位在右下角。 */
  it('没有弹窗时挂在右下角', () => {
    expect(ruleBody('.dt-toasts')).toMatch(/bottom:\s*20px/)
  })

  /** 验证有可见弹窗时消息容器切换至右上角。 */
  it('有弹窗开着时改挂右上角', () => {
    const body = ruleBody(OPEN_MODAL_SELECTOR)
    expect(body).toMatch(/top:\s*20px/)
    expect(body).toMatch(/bottom:\s*auto/)
  })

  /** 验证隐藏状态的弹窗不触发消息容器换位。 */
  it('被收起的页签里挂着的弹窗（v-show 藏起）不算开着', () => {
    expect(CSS).not.toContain('body:has(.dt-modal) .dt-toasts')
    expect(ruleBody(OPEN_MODAL_SELECTOR)).not.toBe('')
  })

  /** 验证页面存在可见的底部避让标记时消息容器切换至右上角。 */
  it('存在可见的底部避让标记时改挂右上角', () => {
    const body = ruleBody(AVOID_BOTTOM_SELECTOR)
    expect(body).toMatch(/top:\s*20px/)
    expect(body).toMatch(/bottom:\s*auto/)
  })

  /** 验证隐藏状态的底部避让标记不触发消息容器换位。 */
  it('被藏起的底部避让标记（v-show 藏起）不触发换位', () => {
    expect(CSS).not.toContain(
      'body:has([data-dt-toast-avoid=bottom]) .dt-toasts',
    )
    expect(ruleBody(AVOID_BOTTOM_SELECTOR)).not.toBe('')
  })
})
