<script setup lang="ts">
/** @fileoverview 文本块模块渲染组件，逐行展示静态文本并应用排版与外观配置。 */
import type { ModuleMeta } from '@dt/contracts'
import { computed, type CSSProperties } from 'vue'

import ModulePanel from '../../shared/ModulePanel.vue'
import {
  readBoolean,
  readEnum,
  readNumber,
  readText,
  readTrimmedText,
} from '../../shared/config'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const BLANK_LINE = '\u00a0' // 空行占位字符

// 垂直对齐选项到 flex 对齐值的映射
const V_ALIGNS = {
  top: 'flex-start',
  center: 'center',
  bottom: 'flex-end',
} as const

const FONT_FAMILY_KINDS = ['sans', 'display', 'mono', 'custom'] as const // 支持的字体档位列表
/** 字体档位联合类型。 */
type FontFamilyKind = (typeof FONT_FAMILY_KINDS)[number]

// 主题内置字体变量映射
const FONT_FAMILIES = {
  display: 'var(--font-display)',
  mono: 'var(--font-mono)',
} as const

/** 文本块内联样式类型，包含辉光半径自定义属性。 */
type TextBlockStyle = CSSProperties & { '--dt-text-glow-radius'?: string }

/**
 * 将数值限制在闭区间内。
 * @param value 待限制的数值
 * @param low 区间下限
 * @param high 区间上限
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 解析最终应用的 font-family，空串表示继承外层字体。
 * @param kind 字体档位
 * @param custom 自定义字体名称
 */
function fontFamilyOf(kind: FontFamilyKind, custom: string): string {
  if (kind === 'sans') return ''
  if (kind === 'custom') return custom
  return FONT_FAMILIES[kind]
}

const title = computed(() => readText(props.config.title))

const lines = computed(() =>
  readText(props.config.text, '示例文本')
    .split(/\r?\n/)
    .map((text, index) => ({
      key: `${index}:${text}`,
      text: text === '' ? BLANK_LINE : text,
    })),
)

const overflow = computed(() =>
  readEnum(
    props.config.overflow,
    ['hidden', 'scroll', 'ellipsis'] as const,
    'hidden',
  ),
)

const isGlowing = computed(() => readBoolean(props.config.glow))

const glowRadius = computed(() =>
  clamp(readNumber(props.config.glowRadius, 10), 0, 40),
)

const style = computed<TextBlockStyle>(() => {
  const background = readText(props.config.background)
  const letterSpacing = clamp(readNumber(props.config.letterSpacing, 0), 0, 40)
  const opacity = clamp(readNumber(props.config.opacity, 1), 0, 1)
  const family = fontFamilyOf(
    readEnum(props.config.fontFamily, FONT_FAMILY_KINDS, 'sans'),
    readTrimmedText(props.config.fontFamilyCustom),
  )
  const softness = clamp(readNumber(props.config.softness, 0), 0, 2)
  const value: TextBlockStyle = {
    ...(softness > 0 ? { filter: `blur(${softness}px)` } : {}),
    padding: `${clamp(readNumber(props.config.padding, 8), 0, 48)}px`,
    color: readText(
      props.config.color,
      'var(--card-text, var(--text-primary))',
    ),
    fontSize: `${clamp(readNumber(props.config.fontSize, 16), 8, 120)}px`,
    fontWeight: clamp(readNumber(props.config.weight, 400), 100, 900),
    lineHeight: clamp(readNumber(props.config.lineHeight, 1.4), 1, 3),
    textAlign: readEnum(
      props.config.align,
      ['left', 'center', 'right'] as const,
      'left',
    ),
    justifyContent:
      V_ALIGNS[
        readEnum(
          props.config.vAlign,
          ['top', 'center', 'bottom'] as const,
          'center',
        )
      ],
    overflow: overflow.value === 'scroll' ? 'auto' : 'hidden',
  }
  if (background !== '') value.background = background
  if (letterSpacing > 0) value.letterSpacing = `${letterSpacing}px`
  if (opacity < 1) value.opacity = opacity
  if (family !== '') value.fontFamily = family
  if (isGlowing.value) value['--dt-text-glow-radius'] = `${glowRadius.value}px`
  return value
})
</script>

<template>
  <ModulePanel :title="title">
    <div
      class="dt-text-block"
      :class="{
        'dt-text-block--glow': isGlowing,
        'dt-text-block--ellipsis': overflow === 'ellipsis',
      }"
      :style="style"
    >
      <span v-for="line in lines" :key="line.key" class="dt-text-block__line">{{
        line.text
      }}</span>
    </div>
  </ModulePanel>
</template>

<style scoped lang="scss">
.dt-text-block {
  display: flex;
  width: 100%;
  height: 100%;
  flex-direction: column;
  letter-spacing: 0.02em;
}

.dt-text-block__line {
  display: block;
  white-space: pre-wrap;
}

.dt-text-block--ellipsis .dt-text-block__line {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dt-text-block--glow {
  text-shadow: 0 0 var(--dt-text-glow-radius, 10px) currentcolor;
}
</style>
