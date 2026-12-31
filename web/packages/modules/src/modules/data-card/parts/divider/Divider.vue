<script setup lang="ts">
/**
 * @fileoverview 数据卡片分隔线部件的渲染组件，用于在区域间绘制分隔线或留白。
 */
import { computed, type CSSProperties } from 'vue'

import type { CardPartProps } from '../../../../cardParts/types'
import { readEnum, readNumber, readText } from '../../../../shared/config'

const props = defineProps<CardPartProps>()

const LOOKS = ['line', 'dashed', 'blank'] as const // 分隔线样式

const look = computed(() => readEnum(props.part.look, LOOKS, 'line'))

const style = computed<CSSProperties>(() => {
  const gap = `${String(readNumber(props.part.gap, 6))}px`
  const color = readText(props.part.color)
  return {
    marginTop: gap,
    marginBottom: gap,
    ...(color === '' ? {} : { borderColor: color }),
  }
})
</script>

<template>
  <hr
    v-if="look !== 'blank'"
    class="dc-rule"
    :class="`dc-rule--${look}`"
    :style="style"
  />
  <span
    v-else
    class="dc-rule dc-rule--blank"
    :style="style"
    aria-hidden="true"
  />
</template>

<style scoped lang="scss">
.dc-rule {
  display: block;
  width: 100%;
  margin-right: 0;
  margin-left: 0;
  border: 0;
  border-top: 1px solid var(--card-border, var(--border-subtle));
}

.dc-rule--dashed {
  border-top-style: dashed;
}

.dc-rule--blank {
  border-top-color: transparent;
}
</style>
