<script setup lang="ts">
/**
 * @fileoverview 数据卡片名称部件的渲染组件，展示数据格名称及可选前导圆点。
 */
import { computed, type CSSProperties } from 'vue'

import type { CardPartProps } from '../../../../cardParts/types'
import { readBoolean, readEnum, readNumber } from '../../../../shared/config'

const props = defineProps<CardPartProps>()

const TONES = ['secondary', 'primary', 'title', 'accent', 'cell'] as const // 文字色调

/** 当前文字色调档位。 */
const tone = computed(() => readEnum(props.part.tone, TONES, 'secondary'))

const hasDot = computed(() => readBoolean(props.part.dot, false))

const style = computed<CSSProperties>(() => ({
  fontSize: `${String(readNumber(props.part.size, 12))}px`,
  opacity: readNumber(props.part.opacity, 1),
}))
</script>

<template>
  <span
    v-if="cell.label !== ''"
    class="dc-label"
    :class="[`dc-label--${tone}`, { 'dc-label--dot': hasDot }]"
    :style="style"
  >
    <i v-if="hasDot" class="dc-label__dot" aria-hidden="true" />
    <span class="dc-label__text">{{ cell.label }}</span>
  </span>
</template>

<style scoped lang="scss">
.dc-label {
  display: block;
  overflow: hidden;
  line-height: 1.4;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dc-label--secondary {
  color: var(--text-secondary);
}

.dc-label--primary {
  color: var(--text-primary);
}

.dc-label--title {
  color: var(--text-title);
}

.dc-label--accent {
  color: var(--accent-primary);
}

.dc-label--cell {
  color: var(--dc-cell-color, var(--text-title));
}

.dc-label--dot {
  display: flex;
  align-items: center;
  gap: 5px;
}

.dc-label__text {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dc-label__dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dc-cell-color, var(--accent-primary));
  box-shadow: 0 0 5px var(--dc-cell-color, var(--accent-primary));
}
</style>
