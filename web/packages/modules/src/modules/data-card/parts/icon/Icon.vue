<script setup lang="ts">
/**
 * @fileoverview 数据卡片图标部件的渲染组件，展示数据格图标或默认回落图标。
 */
import { computed, type CSSProperties } from 'vue'

import type { CardPartProps } from '../../../../cardParts/types'
import { resolveImageValue } from '../../../../shared/assetImage'
import { readEnum, readNumber, readText } from '../../../../shared/config'

const props = defineProps<CardPartProps>()

const SHAPES = ['none', 'circle', 'square'] as const // 图标底衬形状

/** 当前生效的图标地址。 */
const src = computed(() =>
  props.cell.icon === ''
    ? resolveImageValue(readText(props.part.fallback).trim(), 'icon')
    : props.cell.icon,
)

const shape = computed(() => readEnum(props.part.shape, SHAPES, 'none'))

const style = computed<CSSProperties>(() => {
  const size = `${String(readNumber(props.part.size, 20))}px`
  return { width: size, height: size }
})
</script>

<template>
  <span
    v-if="src !== ''"
    class="dc-icon"
    :class="`dc-icon--${shape}`"
    :style="style"
  >
    <img class="dc-icon__img" :src="src" alt="" />
  </span>
</template>

<style scoped lang="scss">
.dc-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
}

.dc-icon__img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.dc-icon--circle,
.dc-icon--square {
  padding: 10%;
  background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
}

.dc-icon--circle {
  border-radius: 50%;
}

.dc-icon--square {
  border-radius: var(--radius-sm);
}
</style>
