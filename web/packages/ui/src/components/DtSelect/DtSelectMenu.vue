<script setup lang="ts">
/**
 * @fileoverview DtSelect 的浮层：搜索框 + 选项列表。只负责渲染与滚动，
 * 选中、键盘与定位都在 DtSelect 里。
 *
 * ⚠ teleport 到 body：`position: fixed` 的包含块会被祖先的 `transform` /
 * `filter` / `backdrop-filter` 劫持——本仓的顶栏与侧栏正好都开了 backdrop-blur，
 * 不 teleport 的话浮层会贴到那些元素上而不是视口。
 */
import { nextTick, ref, watch } from 'vue'
import type { DtSelectOption } from '@dt/contracts'
import DtIcon from '../DtIcon/DtIcon.vue'

/** 搜索这件事的四个取值：要不要、当前词、占位、无结果时的文案。 */
export interface DtSelectMenuSearch {
  enabled: boolean
  remote?: boolean
  query: string
  placeholder: string
  emptyText: string
}

const props = defineProps<{
  id: string
  options: readonly DtSelectOption[]
  selected: string
  activeIndex: number
  style: Record<string, string>
  search: DtSelectMenuSearch
  labelledby: string | undefined
  /** teleport 目标。见 DtSelect 里挑目标的理由。 */
  to: string | HTMLElement
}>()

const emit = defineEmits<{
  pick: [option: DtSelectOption]
  hover: [index: number]
  'update:query': [value: string]
  keydown: [event: KeyboardEvent]
}>()

const el = ref<HTMLElement | null>(null)
const searchEl = ref<HTMLInputElement | null>(null)

/** 键盘移动高亮时把它滚进可视区；`nearest` 保证不会整页跳。 */
function scrollActiveIntoView(): void {
  el.value
    ?.querySelector<HTMLElement>('[data-active="true"]')
    ?.scrollIntoView({ block: 'nearest' })
}

function searchKeydown(event: KeyboardEvent): void {
  const action = el.value?.querySelector<HTMLButtonElement>(
    '.dt-select-menu__actions button:not([disabled])',
  )
  if (props.search.remote && event.key === 'Tab' && !event.shiftKey && action) {
    event.preventDefault()
    action.focus()
  } else emit('keydown', event)
}

function focusSearch(): void {
  searchEl.value?.focus()
}

watch(
  () => props.activeIndex,
  () => {
    void nextTick(scrollActiveIntoView)
  },
)

defineExpose({ el, focusSearch, scrollActiveIntoView })
</script>

<template>
  <Teleport :to="to">
    <div ref="el" class="dt-select-menu" :style="style" data-dt-nested-overlay>
      <div v-if="search.enabled" class="dt-select-menu__search">
        <DtIcon name="search" :size="13" />
        <input
          ref="searchEl"
          class="dt-select-menu__input"
          type="text"
          autocomplete="off"
          :placeholder="search.placeholder"
          :value="search.query"
          :aria-controls="id"
          :aria-activedescendant="
            activeIndex >= 0 ? `${id}-o${activeIndex}` : undefined
          "
          @input="
            emit(
              'update:query',
              ($event.target as HTMLInputElement | null)?.value ?? '',
            )
          "
          @keydown="searchKeydown"
        />
      </div>

      <div
        v-if="$slots.actions"
        class="dt-select-menu__actions"
        @click="search.remote && focusSearch()"
        @keydown.esc.stop.prevent="focusSearch"
      >
        <slot name="actions" />
      </div>
      <ul
        :id="id"
        class="dt-select-menu__list"
        role="listbox"
        :aria-labelledby="labelledby"
      >
        <li
          v-for="(option, index) in options"
          :id="`${id}-o${index}`"
          :key="option.value"
          class="dt-select-menu__item"
          :class="{
            'is-active': index === activeIndex,
            'is-selected': option.value === selected,
            'is-disabled': option.disabled === true,
          }"
          role="option"
          :data-active="index === activeIndex"
          :aria-selected="option.value === selected"
          :aria-disabled="option.disabled === true || undefined"
          @mouseenter="emit('hover', index)"
          @click="option.disabled === true ? undefined : emit('pick', option)"
        >
          <span class="dt-select-menu__label">{{ option.label }}</span>
          <DtIcon
            v-if="option.value === selected"
            name="check"
            :size="14"
            class="dt-select-menu__tick"
          />
        </li>
        <li v-if="options.length === 0" class="dt-select-menu__empty">
          {{ search.emptyText }}
        </li>
      </ul>
    </div>
  </Teleport>
</template>

<style scoped lang="scss">
.dt-select-menu {
  display: flex;
  flex-direction: column;
  max-height: 18rem;
  overflow: hidden;
  background: var(--surface-overlay);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  box-shadow: var(--fx-shadow-menu);
  backdrop-filter: blur(6px);
  animation: dt-overlay-enter var(--motion-fast) var(--motion-ease-enter);

  &__search {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-subtle);
    color: var(--text-disabled);
  }

  &__actions {
    flex-shrink: 0;
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-subtle);
  }

  &__input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    outline: none;
    color: var(--text-primary);
    font: inherit;
    font-size: var(--font-size-compact);

    &::placeholder {
      color: var(--text-disabled);
    }
  }

  &__list {
    overflow-y: auto;
    margin: 0;
    padding: 4px;
    list-style: none;
  }

  &__item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 10px;
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    font-size: var(--font-size-compact);
    cursor: pointer;

    // 高亮跟着键盘与指针走：两者共用一个状态，免得出现两条高亮
    &.is-active {
      background: rgba(var(--accent-primary-rgb), 0.14);
      color: var(--text-primary);
    }

    &.is-selected {
      color: var(--accent-on-surface);
    }

    &.is-disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
  }

  &__label {
    min-width: 0;
    overflow-wrap: anywhere;
    line-height: var(--line-height-body);
  }

  &__tick {
    flex-shrink: 0;
  }

  &__empty {
    padding: 16px 10px;
    text-align: center;
    color: var(--text-disabled);
    font-size: var(--font-size-caption);
    overflow-wrap: anywhere;
  }
}
</style>
