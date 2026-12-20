/** @fileoverview 单动画控制的持久化形状与状态值。 */
// 动画条件比较运算符集合
export const ANIMATION_OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
] as const
export const ANIMATION_MODES = ['off', 'always', 'point'] as const // 动画播放方式
export const ANIMATION_STOPS = ['pause', 'reset'] as const // 动画停止策略
export const ANIMATION_LOOPS = ['repeat', 'once'] as const // 动画循环模式

/** 单条模型动画控制配置。 */
export interface TwinAnimationControl {
  clip: string
  name: string
  mode: (typeof ANIMATION_MODES)[number]
  operator: (typeof ANIMATION_OPERATORS)[number]
  threshold: number
  speed: number
  stop: (typeof ANIMATION_STOPS)[number]
  restart: boolean
  loop: (typeof ANIMATION_LOOPS)[number]
  missing: (typeof ANIMATION_STOPS)[number]
}
/** 按剪辑名索引的动画实时触发值映射。 */
export type TwinAnimationValues = Readonly<Record<string, unknown>>
