<script setup lang="ts">
/** @fileoverview 自定义下拉选择组件，支持可选搜索与键盘导航。 */
import { computed, ref, useId, watch } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtSelectOption, DtSize } from '@dt/contracts'
import DtField from '../DtField/DtField.vue'
import DtIcon from '../DtIcon/DtIcon.vue'
import DtSelectMenu from './DtSelectMenu.vue'
import { useSelectMenu } from './useSelectMenu'
import { resolveKey } from './keyboard'
import type { SelectAction } from './keyboard'
import type { DtSelectMenuWidth } from '../../overlay/placement'
import { isImeKeydown } from '../../shared/ime'
import {
  SEARCHABLE_THRESHOLD,
  filterOptions,
  firstEnabled,
  indexOfValue,
  lastEnabled,
  nextEnabled,
} from './options'

/** 下拉展示与交互配置项。 */
export interface DtSelectDisplay {
  closeOnSelect?: boolean
  placeholder?: string
  /** 搜索框启用模式。 */
  searchable?: boolean | 'auto' | 'remote'
  /** 当前值未出现在当前选项列表中时显示的标签。 */
  selectedLabel?: string | undefined
  searchPlaceholder?: string
  emptyText?: string
  /** 首选展开方向。 */
  placement?: 'bottom' | 'top'
  /** 浮层宽度模式。 */
  menuWidth?: DtSelectMenuWidth
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: readonly DtSelectOption[]
    label?: string | undefined
    hint?: string | undefined
    error?: string | undefined
    /** 无可见标签时供读屏使用的名称。 */
    ariaLabel?: string | undefined
    size?: DtSize | undefined
    disabled?: boolean | undefined
    required?: boolean | undefined
    display?: DtSelectDisplay | undefined
  }>(),
  {
    size: DT_CONTROL_DEFAULT_SIZE,
    disabled: false,
    required: false,
    display: undefined,
  },
)

// 默认显示配置。
const DISPLAY_DEFAULTS = {
  closeOnSelect: true,
  placeholder: '请选择',
  searchable: 'auto',
  searchPlaceholder: '搜索…',
  selectedLabel: '',
  emptyText: '无匹配项',
  placement: 'bottom',
  menuWidth: 'trigger',
} as const satisfies Required<DtSelectDisplay>

const display = computed(() => ({ ...DISPLAY_DEFAULTS, ...props.display }))

const emit = defineEmits<{
  'update:modelValue': [value: string]
  search: [keyword: string]
  close: []
}>()

const menuId = useId()
const trigger = ref<HTMLButtonElement | null>(null)

const panel = useSelectMenu({
  placement: () => display.value.placement,
  menuWidth: () => display.value.menuWidth,
  hasSearch: () => showSearch.value,
  initialIndex: () => {
    const selected = indexOfValue(visible.value, props.modelValue)
    return selected >= 0 ? selected : firstEnabled(visible.value)
  },
})
const { isOpen: open, query, activeIndex, root, menu } = panel

const menuProps = computed(() => ({
  id: menuId,
  options: visible.value,
  selected: props.modelValue,
  activeIndex: activeIndex.value,
  style: panel.style.value,
  search: {
    enabled: showSearch.value,
    remote: display.value.searchable === 'remote',
    query: query.value,
    placeholder: display.value.searchPlaceholder,
    emptyText: display.value.emptyText,
  },
  to: panel.host.value,
}))

const visible = computed(() =>
  display.value.searchable === 'remote'
    ? props.options
    : filterOptions(props.options, query.value),
)
watch(
  [open, query],
  ([isOpen, keyword], [wasOpen]) => {
    if (display.value.searchable !== 'remote') return
    if (isOpen) emit('search', keyword)
    else if (wasOpen) emit('close')
  },
  { flush: 'sync' },
)

const selectedOption = computed(() =>
  props.options.find((option) => option.value === props.modelValue),
)
const showSearch = computed(() =>
  display.value.searchable === 'auto'
    ? props.options.length >= SEARCHABLE_THRESHOLD
    : display.value.searchable !== false,
)
const displayLabel = computed(
  () =>
    selectedOption.value?.label ??
    ((props.modelValue && display.value.selectedLabel) ||
      display.value.placeholder),
)
const activeDescendant = computed(() =>
  open.value && !showSearch.value && activeIndex.value >= 0
    ? `${menuId}-o${activeIndex.value}`
    : undefined,
)

const close = panel.close

/** 打开下拉菜单。 */
function openMenu(): void {
  if (props.disabled !== true) panel.open()
}

/**
 * 选中指定选项。
 * @param option 目标选项
 */
function pick(option: DtSelectOption): void {
  if (option.disabled === true) return
  emit('update:modelValue', option.value)
  if (!display.value.closeOnSelect) {
    if (showSearch.value) menu.value?.focusSearch()
    else trigger.value?.focus()
    return
  }
  close()
  trigger.value?.focus()
}

/**
 * 按步长移动当前高亮选项。
 * @param delta 移动步长
 */
function move(delta: number): void {
  if (!open.value) {
    openMenu()
    return
  }
  activeIndex.value = nextEnabled(visible.value, activeIndex.value, delta)
}

/**
 * 将高亮跳转到首个或末个可用选项。
 * @param to 跳转目标位置
 */
function jumpTo(to: 'first' | 'last'): void {
  activeIndex.value =
    to === 'first' ? firstEnabled(visible.value) : lastEnabled(visible.value)
}

/** 选中当前高亮的选项。 */
function pickActive(): void {
  const option = visible.value[activeIndex.value]
  if (option !== undefined) pick(option)
}

/** 切换下拉菜单的展开状态。 */
function toggle(): void {
  if (open.value) close()
  else openMenu()
}

/**
 * 执行解析后的键盘动作。
 * @param action 下拉动作
 */
function apply(action: SelectAction): void {
  switch (action.kind) {
    case 'open':
      openMenu()
      return
    case 'move':
      move(action.delta)
      return
    case 'jump':
      jumpTo(action.to)
      return
    case 'pick':
      pickActive()
      return
    case 'clear-query':
      query.value = ''
      return
    case 'toggle':
      toggle()
      return
    case 'close':
      close()
      trigger.value?.focus()
  }
}

/**
 * 判断动作是否应阻止按键事件继续冒泡。
 * @param action 下拉动作
 */
function stopsAtSelect(action: SelectAction): boolean {
  return (
    action.kind === 'clear-query' || (action.kind === 'close' && action.stop)
  )
}

/**
 * 处理触发器与搜索框的键盘交互。
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
  if (props.disabled === true || isImeKeydown(event)) return
  const action = resolveKey(event.key, {
    isOpen: open.value,
    hasSearch: showSearch.value,
    hasQuery: query.value !== '',
  })
  if (action === null) return
  event.preventDefault()
  if (stopsAtSelect(action)) event.stopPropagation()
  apply(action)
}

watch(visible, (options) => {
  if (!open.value) return
  if (activeIndex.value > options.length - 1 || activeIndex.value < 0) {
    activeIndex.value = firstEnabled(options)
  }
})

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled === true) close()
  },
)
</script>

<template>
  <DtField
    :label="label"
    :hint="hint"
    :error="error"
    :required="required"
    :size="size"
  >
    <template v-if="$slots['label-extra']" #label-extra
      ><slot name="label-extra"
    /></template>
    <template #default="{ id, describedby, invalid }">
      <div
        ref="root"
        class="dt-select"
        :class="[
          `dt-select--${size}`,
          {
            'dt-select--disabled': disabled,
            'dt-select--invalid': invalid,
            'is-open': open,
          },
        ]"
      >
        <button
          :id="id"
          ref="trigger"
          type="button"
          class="dt-select__trigger"
          role="combobox"
          :disabled="disabled"
          :aria-expanded="open"
          :aria-controls="menuId"
          aria-haspopup="listbox"
          :aria-label="ariaLabel"
          :aria-invalid="invalid || undefined"
          :aria-describedby="describedby"
          :aria-activedescendant="activeDescendant"
          @click="open ? close() : openMenu()"
          @keydown="onKeydown"
        >
          <span
            class="dt-select__value"
            :class="{
              'is-placeholder':
                !selectedOption && !(modelValue && display.selectedLabel),
            }"
          >
            {{ displayLabel }}
          </span>
          <DtIcon
            class="dt-select__caret"
            :name="open ? 'chevron-up' : 'chevron-down'"
            :size="14"
          />
        </button>

        <DtSelectMenu
          v-if="open"
          ref="menu"
          v-bind="menuProps"
          :labelledby="label ? id : undefined"
          @pick="pick"
          @hover="activeIndex = $event"
          @update:query="query = $event"
          @keydown="onKeydown"
        >
          <template v-if="$slots['menu-actions']" #actions>
            <slot name="menu-actions" :options="visible" :query="query" />
          </template>
        </DtSelectMenu>
      </div>
    </template>
    <template v-if="$slots.actions" #actions>
      <slot name="actions" />
    </template>
  </DtField>
</template>

<style scoped lang="scss">
@use './select';
</style>
