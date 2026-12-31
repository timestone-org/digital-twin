/**
 * @fileoverview 验证动效令牌在减少动态模式下的归零与入场动画关键帧约束。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 设计令牌样式表全文。
const TOKENS = readFileSync(
  join(process.cwd(), 'packages/tokens/src/tokens.scss'),
  'utf8',
)
const MOTION_TOKENS = ['--motion-fast', '--motion-enter', '--motion-exit'] // 需受减少动态偏好的动效时长令牌列表。

/**
 * 提取指定名称的 CSS keyframes 声明块文本。
 * @param name 关键帧动画名称
 */
function keyframes(name: string): string {
  const found = new RegExp(`@keyframes ${name} \\{[\\s\\S]*?\\n\\}`).exec(
    TOKENS,
  )
  return found?.[0] ?? ''
}

/** 验证动效令牌与弹层入场关键帧契约。 */
describe('动效 token', () => {
  /** 验证动效时长令牌在减少动态偏好下均置为零。 */
  it.each(MOTION_TOKENS)('%s 在减少动态时压成 0', (token) => {
    const [base, reduced] = TOKENS.split('prefers-reduced-motion: reduce')
    expect(base).toMatch(new RegExp(`${token}: [1-9]\\d*ms`))
    expect(reduced).toContain(`${token}: 0ms`)
  })

  /** 验证弹层入场关键帧仅声明起点且不保留终点变换。 */
  it('入场 keyframes 只写起点：终点要回到元素自身，不许钉死 transform', () => {
    const frames = keyframes('dt-overlay-enter')
    expect(frames).toContain('from')
    expect(frames).not.toMatch(/\bto \{/)
    expect(frames).not.toContain('scale')
  })
})
