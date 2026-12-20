<script setup lang="ts">
/** @fileoverview 部件装配导航栏组件，按层级展示装配结构与状态色并支持切换当前部件。 */
import type { TwinAssemblyNode, TwinPartValues } from '@dt/twin-config'
import { computed, type CSSProperties } from 'vue'

import { partToneCss } from './partToneCss'

const props = defineProps<{
  /** 装配清单，第一项是打开的那个部件自己。 */
  nodes: readonly TwinAssemblyNode[]
  /** 现在看的是哪个部件。 */
  currentId: string
  /** 部件状态染色那一路实时值，连接轨据它上色。 */
  values: TwinPartValues
}>()

const emit = defineEmits<{ select: [partId: string] }>()

/** 一行左边的一格连接轨。 */
interface RailGuide {
  key: string
  /** 末端那一格：伸出横 tick。 */
  tip: boolean
  /** 同层最后一个：竖线收成半截，轨道到此为止。 */
  last: boolean
  style: CSSProperties
}

/** 装配栏单行展示数据。 */
interface RailRow {
  id: string
  label: string
  /** 打开的那个部件自己，字重与菱标都与后代不同。 */
  root: boolean
  guides: RailGuide[]
}

/**
 * 生成指定装配节点的连接轨格数据。
 * @param node 装配节点信息
 * @param tone 节点状态色值
 */
function guidesOf(node: TwinAssemblyNode, tone: string): RailGuide[] {
  const count = Math.max(node.depth, 1)
  return Array.from({ length: count }, (_, index) => {
    const tip = index === count - 1
    return {
      key: `${node.part.id}:${index}`,
      tip,
      last: tip && node.isLast && node.depth > 0,
      style: tip && tone !== '' ? { '--tone': tone } : {},
    }
  })
}

const rows = computed<RailRow[]>(() =>
  props.nodes.map((node) => ({
    id: node.part.id,
    label: node.part.name === '' ? node.part.id : node.part.name,
    root: node.depth === 0,
    guides: guidesOf(node, partToneCss(node.part, props.values)),
  })),
)
</script>

<template>
  <nav class="twin-assembly" aria-label="装配">
    <p class="twin-assembly__cap">
      装配<span class="twin-assembly__count">{{ rows.length }} 件</span>
    </p>
    <ul class="twin-assembly__list">
      <li v-for="row in rows" :key="row.id">
        <button
          type="button"
          class="twin-assembly__row"
          :class="{
            'is-root': row.root,
            'is-active': row.id === currentId,
          }"
          :aria-current="row.id === currentId ? 'true' : undefined"
          :data-test="`assembly-row-${row.id}`"
          @click="emit('select', row.id)"
        >
          <span
            v-for="guide in row.guides"
            :key="guide.key"
            class="twin-assembly__guide"
            :class="{
              'is-root': row.root,
              'is-tip': guide.tip && !row.root,
              'is-last': guide.last,
            }"
            :style="guide.style"
            aria-hidden="true"
          />
          <span class="twin-assembly__name">{{ row.label }}</span>
        </button>
      </li>
    </ul>
  </nav>
</template>

<style scoped lang="scss">
.twin-assembly {
  display: flex;
  flex-direction: column;
  min-width: 0;

  &__cap {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin: 0;
    padding: 0 0 8px 2px;
    border-bottom: 1px solid var(--border-subtle);
    color: var(--tp-accent);
    font-family: var(--font-display);
    font-size: var(--font-size-caption);
    font-weight: 600;
    letter-spacing: 0.2em;
  }

  &__count {
    color: var(--text-disabled);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
  }

  &__list {
    display: flex;
    flex-direction: column;
    margin: 6px 0 0;
    padding: 0;
    max-height: var(--tp-stage-height, 260px);
    overflow-y: auto;
    list-style: none;
    scrollbar-width: thin;
  }

  &__row {
    position: relative;
    display: flex;
    align-items: stretch;
    width: 100%;
    padding: 0 8px 0 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: var(--font-size-compact);
    line-height: 1.4;
    text-align: left;
    cursor: pointer;

    &:hover {
      background: var(--surface-raised);
      color: var(--text-primary);
    }

    &:focus-visible {
      outline: 2px solid var(--tp-accent);
      outline-offset: -2px;
    }

    &.is-active {
      background: color-mix(in srgb, var(--tp-accent) 12%, transparent);
      color: var(--text-primary);

      &::before {
        content: '';
        position: absolute;
        inset: 3px auto 3px 0;
        width: 2px;
        background: var(--tp-accent);
      }
    }
  }

  &__guide {
    position: relative;
    flex: none;
    width: 14px;

    &::before {
      content: '';
      position: absolute;
      top: 0;
      bottom: 0;
      left: 6px;
      width: 1px;
      background: color-mix(in srgb, var(--tp-accent) 28%, transparent);
    }

    &.is-tip::after {
      content: '';
      position: absolute;
      top: 50%;
      left: 6px;
      width: 7px;
      height: 1px;
      background: var(--tone, var(--border-hover));
    }

    &.is-last::before {
      bottom: 50%;
    }

    &.is-root::before {
      display: none;
    }

    &.is-root::after {
      content: '';
      position: absolute;
      top: 50%;
      left: 4px;
      width: 7px;
      height: 7px;
      border-radius: 2px;
      background: var(--tone, var(--border-hover));
      transform: translateY(-50%) rotate(45deg);
    }
  }

  @container (max-width: 620px) {
    &__list {
      max-height: none;
    }
  }

  &__name {
    flex: 1 1 auto;
    min-width: 0;
    padding: 7px 0 7px 6px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  &__row.is-root &__name {
    color: var(--text-title);
    font-family: var(--font-display);
    font-weight: 600;
  }
}
</style>
