<script setup lang="ts">
/**
 * @fileoverview 通用横条列表组件，支持单值排行、前后对比、分段堆叠与区间展示，
 * 并附带参考线、阈值线、图例与截断提示。
 */
import { DtEmpty, DtTooltip } from '@dt/ui'
import { computed } from 'vue'

import {
  buildBarList,
  DEFAULT_PAIR_LABELS,
  MAX_BAR_ROWS,
  type BarListItem,
  type BarListMode,
  type BarListRule,
} from '../scripts/barList'

const props = withDefaults(
  defineProps<{
    items: readonly BarListItem[]
    mode?: BarListMode
    unit?: string
    pairLabels?: readonly [string, string]
    reference?: BarListRule | null
    threshold?: BarListRule | null
    caption?: string
    maxItems?: number
    emptyText?: string
  }>(),
  {
    mode: 'single',
    unit: '',
    pairLabels: () => DEFAULT_PAIR_LABELS,
    reference: null,
    threshold: null,
    caption: '',
    maxItems: MAX_BAR_ROWS,
    emptyText: '暂无可展示的条目',
  },
)

const view = computed(() =>
  buildBarList(props.items, {
    mode: props.mode,
    unit: props.unit,
    pairLabels: props.pairLabels,
    reference: props.reference,
    threshold: props.threshold,
    maxItems: props.maxItems,
  }),
)

const moreText = computed(
  () =>
    `项数超过上限：只画了前 ${view.value.shown} 项，另有 ${view.value.hidden} 项没画（共 ${props.items.length} 项）`,
)
</script>

<template>
  <div class="dt-ml-bars">
    <ul v-if="view.legend.length > 0" class="dt-ml-bars__keys">
      <li v-for="one in view.legend" :key="one.key">
        <span
          class="dt-ml-bars__swatch"
          :class="`dt-ml-bars__swatch--${one.kind}`"
        />{{ one.label }}
      </li>
    </ul>
    <ul v-if="view.rows.length > 0" class="dt-ml-bars__rows">
      <li
        v-if="view.ruleLabels.length > 0"
        class="dt-ml-bars__ruler"
        :class="{ 'dt-ml-bars__ruler--tall': view.ruleRows > 1 }"
      >
        <span
          v-for="one in view.ruleLabels"
          :key="one.key"
          class="dt-ml-bars__mark"
          :class="[
            `dt-ml-bars__mark--${one.kind}`,
            `dt-ml-bars__mark--${one.place}`,
            `dt-ml-bars__mark--row${one.row}`,
          ]"
          :style="one.style"
        >
          <span class="dt-ml-bars__mark-text">{{ one.label }}</span>
        </span>
      </li>
      <li v-for="row in view.rows" :key="row.key" class="dt-ml-bars__row">
        <DtTooltip class="dt-ml-bars__name" :content="row.name">
          <span class="dt-ml-bars__label">{{ row.name }}</span>
        </DtTooltip>
        <span class="dt-ml-bars__track" aria-hidden="true">
          <span
            v-for="rule in view.rules"
            :key="rule.key"
            class="dt-ml-bars__rule"
            :class="`dt-ml-bars__rule--${rule.kind}`"
            :style="rule.style"
          />
          <span
            v-for="piece in row.pieces"
            :key="piece.key"
            class="dt-ml-bars__piece"
            :class="[
              `dt-ml-bars__piece--${piece.tone}`,
              `dt-ml-bars__piece--${piece.band}`,
            ]"
            :style="piece.style"
          />
          <span
            v-if="row.whisker"
            class="dt-ml-bars__whisker"
            :style="row.whisker"
          />
          <span v-if="row.tick" class="dt-ml-bars__tick" :style="row.tick" />
          <span v-if="row.dot" class="dt-ml-bars__dot" :style="row.dot" />
        </span>
        <span class="dt-ml-bars__num">{{ row.text }}</span>
      </li>
    </ul>
    <DtEmpty v-else size="inline" :title="emptyText" />
    <p v-if="view.hidden > 0" class="dt-ml-bars__more">{{ moreText }}</p>
    <p v-if="caption !== '' || $slots.caption" class="dt-ml-bars__caption">
      <slot name="caption">{{ caption }}</slot>
    </p>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-bars {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;

  &__keys,
  &__rows {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  &__keys {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__rows {
    display: grid;
    grid-template-columns: fit-content(12rem) minmax(0, 1fr) max-content;
    gap: 0.25rem 0.5rem;
    align-items: center;
    font-size: var(--ctl-hint-fs-sm);
  }

  &__swatch {
    display: inline-block;
    width: 0.75rem;
    height: 0.55rem;
    margin-right: 0.25rem;
    border-radius: var(--radius-sm);
    vertical-align: -1px;
  }

  &__row {
    display: contents;
  }

  &__ruler {
    position: relative;
    height: 1.05rem;
    grid-column: 2;
  }

  &__ruler--tall {
    height: 2.1rem;
  }

  &__mark {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 0;
    color: var(--text-secondary);

    &::after {
      position: absolute;
      top: 100%;
      left: 0;
      height: 0.25rem;
      border-left: 1px dashed var(--text-disabled);
      content: '';
    }
  }

  &__mark--row1::after {
    top: calc(100% - 1.05rem);
    height: 1.3rem;
  }

  &__mark--threshold::after {
    border-left-width: 2px;
    border-left-color: var(--text-secondary);
  }

  &__mark-text {
    position: absolute;
    bottom: 0;
    left: 0;
    line-height: 1.05rem;
    white-space: nowrap;
  }

  &__mark--row1 &__mark-text {
    bottom: 1.05rem;
  }

  &__mark--mid &__mark-text {
    transform: translateX(-50%);
  }

  &__mark--start &__mark-text {
    margin-left: 0.15rem;
  }

  &__mark--end &__mark-text {
    margin-left: -0.15rem;
    transform: translateX(-100%);
  }

  &__name {
    min-width: 0;
    grid-column: 1;
  }

  &__label {
    overflow: hidden;
    min-width: 0;
    color: var(--text-secondary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__track {
    position: relative;
    height: 1rem;
    grid-column: 2;
    overflow: hidden;
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
  }

  &__piece {
    position: absolute;
    border-radius: var(--radius-sm);
  }

  &__piece--full {
    top: 0;
    bottom: 0;
  }

  &__piece--top {
    top: 0;
    bottom: 52%;
  }

  &__piece--bottom {
    top: 52%;
    bottom: 0;
  }

  &__swatch--primary,
  &__piece--primary {
    background-color: rgba(var(--accent-primary-rgb), 0.75);
  }

  &__swatch--before,
  &__piece--before {
    border: 1px dashed var(--text-disabled);
  }

  &__swatch--dropped,
  &__piece--dropped {
    background-color: rgba(var(--state-warning-rgb), 0.5);
    background-image: repeating-linear-gradient(
      45deg,
      rgba(var(--neutral-fg-rgb), 0.45) 0 2px,
      transparent 2px 5px
    );
  }

  &__swatch--danger,
  &__piece--danger {
    border: 1px solid var(--state-danger);
    background-color: rgba(var(--state-danger-rgb), 0.55);
  }

  &__swatch--neutral,
  &__piece--neutral {
    background-color: rgba(var(--neutral-fg-rgb), 0.25);
  }

  &__rule,
  &__tick {
    position: absolute;
    top: 0;
    bottom: 0;
    margin-left: -0.5px;
  }

  &__swatch--zero,
  &__swatch--reference,
  &__swatch--threshold,
  &__swatch--tick {
    width: 0;
  }

  &__swatch--zero,
  &__swatch--reference,
  &__swatch--threshold,
  &__rule {
    border-left: 1px dashed var(--text-disabled);
  }

  &__swatch--zero,
  &__rule--zero {
    border-left-style: solid;
    border-left-color: var(--text-secondary);
  }

  &__swatch--threshold,
  &__rule--threshold {
    border-left-width: 2px;
    border-left-color: var(--text-secondary);
  }

  &__swatch--tick,
  &__tick {
    border-left: 1px solid var(--text-title);
  }

  &__swatch--dot,
  &__dot {
    width: 0.4rem;
    height: 0.4rem;
    border-radius: var(--radius-pill);
    background: var(--accent-primary);
  }

  &__whisker {
    position: absolute;
    top: calc(50% - 0.3rem);
    height: 0.6rem;
    border-inline: 1px solid rgba(var(--text-title-rgb), 0.8);

    &::before {
      position: absolute;
      top: 50%;
      right: 0;
      left: 0;
      border-top: 1px solid rgba(var(--text-title-rgb), 0.8);
      content: '';
    }
  }

  &__dot {
    position: absolute;
    top: 50%;
    margin: -0.2rem 0 0 -0.2rem;
  }

  &__num {
    grid-column: 3;
    color: var(--text-title);
    font-family: var(--font-digit);
    text-align: right;
    white-space: nowrap;
  }

  &__more,
  &__caption {
    margin: 0;
    font-size: var(--ctl-hint-fs-sm);
  }

  &__more {
    color: var(--state-warning-on-surface);
  }

  &__caption {
    color: var(--text-secondary);
  }
}
</style>
