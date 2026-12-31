<script setup lang="ts">
/**
 * @fileoverview 数据卡片短标签部件的渲染组件，展示可配置外观的静态短文本。
 */
import { computed, type CSSProperties } from 'vue'

import type { CardPartProps } from '../../../../cardParts/types'
import { readEnum, readNumber, readText } from '../../../../shared/config'

const props = defineProps<CardPartProps>()

const LOOKS = ['chip', 'plain', 'outline'] as const // 标签样式

const text = computed(() => readText(props.part.text))

const look = computed(() => readEnum(props.part.look, LOOKS, 'chip'))

const style = computed<CSSProperties>(() => {
  const color = readText(props.part.color)
  return {
    fontSize: `${String(readNumber(props.part.size, 11))}px`,
    ...(color === '' ? {} : { color }),
  }
})
</script>

<template>
  <span
    v-if="text !== ''"
    class="dc-tag"
    :class="`dc-tag--${look}`"
    :style="style"
    >{{ text }}</span
  >
</template>

<style scoped lang="scss">
.dc-tag {
  display: inline-flex;
  flex: none;
  align-items: center;
  overflow: hidden;
  color: var(--text-secondary);
  line-height: 1.2;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dc-tag--chip {
  padding: 2px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 12%, transparent);
}

.dc-tag--outline {
  padding: 2px 6px;
  border: 1px solid color-mix(in srgb, currentColor 45%, transparent);
  border-radius: var(--radius-sm);
}
</style>
