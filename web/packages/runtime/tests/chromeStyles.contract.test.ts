/** @fileoverview 契约测试：校验卡片外观样式表与渲染器中的关键绘制与裁切约束。 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = path.dirname(fileURLToPath(import.meta.url)) // 当前测试目录
// 卡片外观样式源码
const STYLES = readFileSync(
  path.resolve(HERE, '../src/styles/chrome.scss'),
  'utf-8',
)
// 模块渲染器源码
const RENDERER = readFileSync(
  path.resolve(HERE, '../src/ModuleRenderer.vue'),
  'utf-8',
)

/**
 * 提取指定选择器对应的首段规则声明体。
 * @param selector 目标选择器文本
 */
function ruleBody(selector: string): string {
  const at = STYLES.indexOf(selector)
  expect(at, `chrome.scss 里找不到 ${selector}`).toBeGreaterThan(-1)
  const open = STYLES.indexOf('{', at)
  return STYLES.slice(open, STYLES.indexOf('\n  }', open)).replace(
    /^\s*\/\/.*$/gm,
    '',
  )
}

/**
 * 提取指定选择器对应的全部规则声明体。
 * @param selector 目标选择器文本
 */
function ruleBodies(selector: string): string[] {
  const bodies: string[] = []
  for (let at = STYLES.indexOf(selector); at > -1;) {
    const open = STYLES.indexOf('{', at)
    bodies.push(STYLES.slice(open, STYLES.indexOf('\n  }', open)))
    at = STYLES.indexOf(selector, at + selector.length)
  }
  expect(bodies.length, `chrome.scss 里找不到 ${selector}`).toBeGreaterThan(0)
  return bodies
}

/** 验证样式源码已成功读取。 */
describe('扫描器确实读到了源码', () => {
  /** 验证关键选择器存在于样式源码中。 */
  it('扫空会让下面每条断言假绿', () => {
    expect(STYLES).toContain('.dt-corners::before')
  })
})

/** 验证渲染器对读数字体变量的局部映射约束。 */
describe('读数字体的模块局部覆盖', () => {
  /** 验证渲染根作用域初始化并回退读数字体变量。 */
  it('渲染根把 card 字体适配到 --font-digit，缺省仍回到鸿蒙基准', () => {
    expect(RENDERER).toContain('--card-digit-font: initial')
    expect(RENDERER).toContain(
      '--font-digit: var(--card-digit-font, var(--font-digit-base))',
    )
  })
})

/** 验证四角角标偏移量受非负约束。 */
describe('四角角标：负偏移等于不画', () => {
  /** 验证角标定位未直接读取未钳制的原始偏移变量。 */
  it('定位一律走夹过的 --dt-corner-off，不直接读原始偏移', () => {
    const positioned = STYLES.match(
      /^\s*(?:top|left|right|bottom):\s*var\(--card-corner-off/gm,
    )
    expect(
      positioned,
      '角标定位直接读了 --card-corner-off：负值会被 overflow:hidden 整个裁掉',
    ).toBeNull()
  })

  /** 验证内部偏移变量下限被钳制在 0 及以上。 */
  it('--dt-corner-off 夹在 0 及以上', () => {
    expect(STYLES).toContain('--dt-corner-off: max(0px, var(--card-corner-off')
  })

  /** 验证角标偏移变量不包含负值兜底。 */
  it('没有任何负数的角标偏移兜底', () => {
    expect(STYLES.match(/var\(--card-corner-off,\s*-/g)).toBeNull()
  })
})

/** 验证四角角标各档位的绘制约束。 */
describe('四角角标：缺省档是一圈方形辉光', () => {
  /** 验证缺省档角标辉光使用盒阴影而非滤镜投影。 */
  it('辉光挂 box-shadow 而不是 drop-shadow', () => {
    const body = ruleBody('.dt-corners > .dt-corner-b::after {')

    expect(STYLES).toContain(
      'box-shadow: 0 0 var(--card-corner-glow, 5px) var(--card-corner-color)',
    )
    expect(body).not.toContain('drop-shadow')
  })

  /** 验证角标基类不绘制边框。 */
  it('基类一笔不描，硬描边只属于另外两档', () => {
    const body = ruleBody('.dt-corners > .dt-corner-b::after {')

    expect(body).toContain('border: 0 solid var(--card-corner-color)')
  })

  /** 验证 L 形角标各角仅绘制朝外的两条边框。 */
  it.each([
    ['.dt-corners--bracket::before {', ['top', 'left']],
    ['.dt-corners--bracket::after {', ['top', 'right']],
    ['.dt-corners--bracket > .dt-corner-b::before {', ['bottom', 'left']],
    ['.dt-corners--bracket > .dt-corner-b::after {', ['bottom', 'right']],
  ])('L 形档 %s 描的是朝外的那两条边', (selector, sides) => {
    const drawn = ruleBodies(selector).some((body) =>
      sides.every((side) => body.includes(`border-${side}-width: 1px`)),
    )

    expect(drawn).toBe(true)
  })

  /** 验证小方点档角标使用背景色填充。 */
  it('小方点档靠底色填实，不靠四边各描 1px', () => {
    const body = ruleBody('.dt-corners--dot > .dt-corner-b::after {')

    expect(body).toContain('background: var(--card-corner-color)')
  })
})

/** 验证切角边框在半透明底色下的描边方式约束。 */
describe('切角边框：半透明底色下的渐变描边', () => {
  /** 验证未使用会透出底色的边框盒背景层。 */
  it('不用 border-box 背景层描边', () => {
    expect(STYLES.match(/\)\s*\n?\s*border-box/g)).toBeNull()
  })
})

/** 验证角括号边框档位的角标互斥与尺寸联动约束。 */
describe('角括号：四角只画一遍', () => {
  /** 验证角括号档位关闭默认角标显示。 */
  it('这一档关掉 .dt-corners 的小角标', () => {
    const body = ruleBody('.dt-module__border.dt-card-border--bracket {')
    expect(body).toContain('--card-corner-display: none')
  })

  /** 验证角括号长度复用角标尺寸变量。 */
  it('括号长度接角标尺寸旋钮', () => {
    const body = ruleBody('.dt-module__border.dt-card-border--bracket {')
    expect(body).toContain('--dt-bracket-len: var(--card-corner-size')
  })
})
