/** @fileoverview Tailwind 文字工具类与背景、边框共享主题语义。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { compile } from 'tailwindcss'
import { expect, it } from 'vitest'

/** 校验强调与状态语义的文字、背景及边框工具类映射到对应主题变量。 */
it('使用表面前景绘制强调与状态文字，保留背景和边框的填充色', async () => {
  const style = readFileSync(
    join(process.cwd(), 'app', 'src', 'styles', 'tailwind.css'),
    'utf8',
  )
  const theme = style.slice(style.indexOf('@theme inline {'))
  const compiler = await compile(`${theme}\n@tailwind utilities;`)
  const uses = [
    ['accent-primary', 'accent-on-surface'],
    ['state-success', 'state-success-on-surface'],
    ['state-warning', 'state-warning-on-surface'],
    ['state-danger', 'state-danger-on-surface'],
    ['state-info', 'state-info-on-surface'],
  ] as const
  const css = compiler.build(
    uses.flatMap(([fill]) => [`text-${fill}`, `bg-${fill}`, `border-${fill}`]),
  )
  for (const [fill, foreground] of uses) {
    expect(css).toContain(`text-${fill} {\n  color: var(--${foreground});`)
    expect(css).toContain(`bg-${fill} {\n  background-color: var(--${fill});`)
    expect(css).toContain(`border-${fill} {\n  border-color: var(--${fill});`)
  }
})
