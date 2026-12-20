<script setup lang="ts">
/**
 * @fileoverview 时间或行序区间覆盖带组件，用于展示数据覆盖范围、缺失断档及请求与实际区间对比。
 */
import { computed, useId } from 'vue'

import type { TimelineRow, TimelineScale } from '../scripts/timelineGeometry'
import { timelineGeometry } from '../scripts/timelineGeometry'

const props = withDefaults(
  defineProps<{
    rows: readonly TimelineRow[]
    scale?: TimelineScale
    span?: { low: number; high: number } | null
    caption?: string
    note?: string
  }>(),
  {
    scale: 'time',
    span: null,
    caption: '',
    note: '',
  },
)

const view = computed(() =>
  timelineGeometry({
    scale: props.scale,
    rows: props.rows,
    span: props.span,
  }),
)

const patternId = `dt-ml-band-${useId()}`

/**
 * 获取区段对应的填充样式引用。
 * @param tone 区段语义类型
 */
function fillOf(tone: string): string | undefined {
  if (tone === 'gap') return `url(#${patternId}-gap)`
  if (tone === 'shuffled') return `url(#${patternId}-shuffled)`
  return undefined
}

const SECONDARY_INSET = 2 // 次要区段相对于主区段的纵向内缩量

/**
 * 计算区段在所属行内的纵向位置与高度。
 * @param tone 区段语义类型
 * @param top 所在行的顶部坐标
 * @param height 所在行的高度
 */
function laneOf(
  tone: string,
  top: number,
  height: number,
): { y: number; height: number } {
  if (tone !== 'secondary' || height <= SECONDARY_INSET * 3) {
    return { y: top, height }
  }
  return { y: top + SECONDARY_INSET, height: height - SECONDARY_INSET * 2 }
}
</script>

<template>
  <figure class="dt-ml-band">
    <figcaption v-if="props.caption">{{ props.caption }}</figcaption>
    <p v-if="view.isBlank" class="dt-ml-band__blank">暂无可展示的时间区段</p>
    <svg
      v-else
      :viewBox="view.viewBox"
      role="img"
      :aria-label="props.caption || '时间覆盖带'"
    >
      <defs>
        <pattern
          :id="`${patternId}-gap`"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
        >
          <path class="dt-ml-band__hatch--gap" d="M0,0L6,6M6,0L0,6" />
        </pattern>
        <pattern
          :id="`${patternId}-shuffled`"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
        >
          <path class="dt-ml-band__hatch--shuffled" d="M0,0L6,6M6,0L0,6" />
        </pattern>
      </defs>
      <g class="dt-ml-band__rows">
        <template v-for="row in view.rows" :key="row.key">
          <text
            class="dt-ml-band__name"
            :x="view.plot.left - 4"
            :y="row.labelTop"
          >
            {{ row.name }}
            <title>{{ row.fullName }}</title>
          </text>
          <rect
            class="dt-ml-band__lane"
            :x="view.plot.left"
            :y="row.top"
            :width="view.plot.right - view.plot.left"
            :height="view.rowHeight"
          />
          <rect
            v-for="bar in row.gaps"
            :key="bar.key"
            class="dt-ml-band__bar dt-ml-band__bar--gap"
            :fill="fillOf(bar.tone)"
            :x="bar.left"
            :y="row.top"
            :width="bar.width"
            :height="view.rowHeight"
          >
            <title>{{ bar.title }}</title>
          </rect>
          <rect
            v-for="bar in row.bars"
            :key="bar.key"
            class="dt-ml-band__bar"
            :class="`dt-ml-band__bar--${bar.tone}`"
            :fill="fillOf(bar.tone)"
            :x="bar.left"
            :y="laneOf(bar.tone, row.top, view.rowHeight).y"
            :width="bar.width"
            :height="laneOf(bar.tone, row.top, view.rowHeight).height"
          >
            <title>{{ bar.title }}</title>
          </rect>
        </template>
      </g>
      <line
        class="dt-ml-band__axis"
        :x1="view.plot.left"
        :y1="view.plot.baseline"
        :x2="view.plot.right"
        :y2="view.plot.baseline"
      />
      <g class="dt-ml-band__xlabels">
        <text
          v-for="tick in view.xTicks"
          :key="tick.key"
          :x="tick.at"
          :y="view.plot.baseline + 10"
        >
          {{ tick.text }}
        </text>
      </g>
    </svg>
    <p class="dt-ml-band__summary">{{ view.summary }}</p>
    <p v-for="text in view.notes" :key="text" class="dt-ml-band__note">
      {{ text }}
    </p>
    <p v-if="props.note" class="dt-ml-band__note">{{ props.note }}</p>
    <ul v-if="view.legend.length > 0" class="dt-ml-band__legend">
      <li v-for="item in view.legend" :key="item.key">
        <span
          class="dt-ml-band__swatch"
          :class="`dt-ml-band__swatch--${item.tone}`"
        />
        {{ item.text }}
      </li>
    </ul>
  </figure>
</template>

<style scoped lang="scss">
.dt-ml-band {
  max-width: var(--dt-ml-chart-max, 44rem);
  margin: 0;

  figcaption {
    margin-bottom: 0.25rem;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  svg {
    width: 100%;
  }

  text {
    fill: var(--text-disabled);
    font-size: 7px;
  }

  &__name {
    text-anchor: end;
  }

  &__xlabels {
    text-anchor: middle;
  }

  &__axis {
    stroke: var(--text-disabled);
  }

  &__lane {
    fill: rgba(var(--neutral-fg-rgb), 0.05);
  }

  &__bar {
    &--primary,
    &--secondary {
      stroke: rgba(var(--neutral-fg-rgb), 0.5);
      stroke-width: 0.6;
    }

    &--primary {
      fill: rgba(var(--accent-primary-rgb), 0.65);
    }

    &--secondary {
      fill: rgba(var(--state-warning-rgb), 0.65);
    }

    &--requested {
      fill: none;
      stroke: var(--text-disabled);
      stroke-width: 1;
    }

    &--shuffled {
      stroke: rgba(var(--neutral-fg-rgb), 0.5);
      stroke-width: 1;
    }

    &--gap {
      stroke: var(--text-disabled);
      stroke-dasharray: 2 2;
    }
  }

  &__hatch--gap,
  &__hatch--shuffled {
    fill: none;
  }

  &__hatch--gap {
    stroke: rgba(var(--neutral-fg-rgb), 0.3);
  }

  &__hatch--shuffled {
    stroke: var(--state-warning);
  }

  &__blank,
  &__summary,
  &__note {
    margin: 0.25rem 0 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__note {
    color: var(--text-disabled);
  }

  &__legend {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin: 0.25rem 0 0;
    padding: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    list-style: none;

    li {
      display: flex;
      gap: 0.25rem;
      align-items: center;
    }
  }

  &__swatch {
    width: 0.75rem;
    height: 0.5rem;
    border: 1px solid var(--text-disabled);
    border-radius: 2px;

    &--primary {
      border-color: var(--accent-primary);
      background: rgba(var(--accent-primary-rgb), 0.65);
    }

    &--secondary {
      height: 0.34rem;
      border-color: var(--state-warning);
      background: rgba(var(--state-warning-rgb), 0.65);
    }

    &--requested {
      border-color: var(--text-disabled);
      background: none;
    }

    &--shuffled {
      border-color: var(--state-warning);
      background: repeating-linear-gradient(
        45deg,
        rgba(var(--state-warning-rgb), 0.2),
        rgba(var(--state-warning-rgb), 0.2) 2px,
        var(--state-warning) 2px,
        var(--state-warning) 3px
      );
    }

    &--gap {
      background: repeating-linear-gradient(
        45deg,
        rgba(var(--neutral-fg-rgb), 0.05),
        rgba(var(--neutral-fg-rgb), 0.05) 2px,
        rgba(var(--neutral-fg-rgb), 0.3) 2px,
        rgba(var(--neutral-fg-rgb), 0.3) 3px
      );
    }
  }
}
</style>
