<script setup lang="ts">
/** @fileoverview 等宽数字展示组件，避免数字变化时引起宽度抖动。 */
import { computed } from 'vue'

const props = defineProps<{ value: string }>()

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * 判断单个字素是否为十进制数字。
 * @param cell 待判断的字素文本
 */
function isDigit(cell: string): boolean {
  return cell.length === 1 && cell >= '0' && cell <= '9'
}

const cells = computed(() =>
  [...segmenter.segment(props.value)].map((piece, index) => ({
    key: `${index}-${piece.segment}`,
    cell: piece.segment,
    digit: isDigit(piece.segment),
  })),
)
</script>

<template>
  <span class="dt-digits">
    <span class="dt-digits__text">{{ value }}</span>
    <span class="dt-digits__cells" aria-hidden="true">
      <span
        v-for="item in cells"
        :key="item.key"
        class="dt-digits__cell"
        :class="{ 'dt-digits__cell--digit': item.digit }"
        >{{ item.cell }}</span
      >
    </span>
  </span>
</template>

<style scoped lang="scss">
.dt-digits {
  white-space: nowrap;

  &__text {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    user-select: none;
  }

  &__cell {
    display: inline-block;
    white-space: pre;
  }

  &__cell--digit {
    width: 1ch;
    text-align: center;
  }
}
</style>
