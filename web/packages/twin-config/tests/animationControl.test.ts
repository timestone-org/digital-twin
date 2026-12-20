/** @fileoverview 动画控制规则的归一化与比较条件求值测试。 */
import { expect, it } from 'vitest'
import {
  animationCondition,
  normalizeAnimationControls,
  animationValuesOf,
} from '../src/animationControl'
/** 验证六种比较运算符的求值与空值处理。 */
it.each([
  ['eq', 1, true],
  ['neq', 1, false],
  ['gt', 2, true],
  ['gte', 1, true],
  ['lt', 0, true],
  ['lte', 1, true],
] as const)('%s 比较条件', (operator, value, result) => {
  const control = normalizeAnimationControls([{ clip: 'a', operator }])[0]
  if (control === undefined) throw new Error('missing control')
  expect(animationCondition(control, value)).toBe(result)
  expect(animationCondition(control, null)).toBeNull()
  expect(animationCondition(control, '')).toBeNull()
})
/** 验证控制项去重、非法输入过滤、速度夹取与值提取。 */
it('去重空名、过滤非法形状、限制速度并保留控制选项', () => {
  expect(normalizeAnimationControls(null)).toEqual([])
  const controls = normalizeAnimationControls([
    null,
    1,
    {},
    {
      clip: '  a  ',
      mode: 'always',
      speed: 100,
      loop: 'once',
      stop: 'reset',
      missing: 'reset',
      restart: true,
    },
    { clip: 'a' },
  ])
  expect(controls).toEqual([
    {
      clip: 'a',
      name: '',
      mode: 'always',
      speed: 4,
      loop: 'once',
      stop: 'reset',
      missing: 'reset',
      restart: true,
      operator: 'eq',
      threshold: 1,
    },
  ])
  expect(animationValuesOf(controls, undefined)).toEqual({ a: null })
  expect(animationValuesOf(controls, [{ value: 0 }])).toEqual({ a: 0 })
})
