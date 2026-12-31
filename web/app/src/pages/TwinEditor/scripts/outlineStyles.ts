/** @fileoverview 大纲与层级树共用的行内动作键样式常量。 */

// 20px 行内图标动作键基础样式
export const OUTLINE_ACT =
  'flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-text-disabled hover:text-accent-primary disabled:cursor-not-allowed disabled:opacity-30'

// 静息隐藏、悬停或聚焦时显示的行内动作键样式
export const OUTLINE_ACT_HIDDEN =
  'opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100'
