<script setup lang="ts">
/**
 * @fileoverview 样式工作台画布右键上下文菜单浮层，支持重叠图层悬停透视、切换选层、
 * 解锁透传与图元常用操作。
 */
import {
  computed,
  nextTick,
  onActivated,
  onDeactivated,
  onUnmounted,
  ref,
  watch,
} from 'vue'

import { useWorkspacePage } from '@/features/workspace/context'
import {
  clampStudioMenuPosition,
  estimateStudioMenuHeight,
  type StyleStudioContextMenuState,
  type StyleStudioMenuAction,
} from '../scripts/styleStudioContextMenu'

const props = defineProps<{ menu: StyleStudioContextMenuState | null }>()

const emit = defineEmits<{
  pickOverlap: [primId: string]
  hoverPrim: [primId: string]
  action: [action: StyleStudioMenuAction, primId: string]
  close: []
}>()

const rootEl = ref<HTMLElement | null>(null)
const measuredSize = ref<{ w: number; h: number } | null>(null)
const overlapping = computed(() => props.menu?.overlapping ?? [])
const showOverlapSection = computed(() => {
  const list = overlapping.value
  return list.length >= 2 || list.some((item) => item.isLocked)
})

const style = computed<Record<string, string>>(() => {
  const menu = props.menu
  if (menu === null) return {}
  const estH = estimateStudioMenuHeight(menu)
  const at = clampStudioMenuPosition(
    menu.x,
    menu.y,
    window.innerWidth,
    window.innerHeight,
    measuredSize.value?.w,
    measuredSize.value?.h ?? estH,
  )
  return { left: `${at.x}px`, top: `${at.y}px` }
})

/** 测量已渲染菜单的真实宽高并同步用于视口钳位。 */
function measureMenuSize(): void {
  const root = rootEl.value
  if (root === null) return
  const rect = root.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) {
    measuredSize.value = { w: Math.ceil(rect.width), h: Math.ceil(rect.height) }
  }
}

/** 获取菜单内当前可聚焦的操作项元素列表。 */
function itemElements(): HTMLElement[] {
  const root = rootEl.value
  if (root === null) return []
  return [
    ...root.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'),
  ]
}

/**
 * 按方向步进循环移动菜单项焦点。
 * @param step 焦点移动方向
 */
function focusBy(step: 1 | -1): void {
  const items = itemElements()
  if (items.length === 0) return
  const active = document.activeElement
  const current = items.findIndex((item) => item === active)
  const next =
    current < 0
      ? step === 1
        ? 0
        : items.length - 1
      : (current + step + items.length) % items.length
  items[next]?.focus()
}

/**
 * 处理菜单打开期间的键盘关闭与项间导航。
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  const forward =
    event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)
  const backward =
    event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey)
  if (!forward && !backward) return
  event.preventDefault()
  event.stopPropagation()
  focusBy(forward ? 1 : -1)
}

/**
 * 点击菜单外部区域时收起菜单。
 * @param event 指针按下事件
 */
function onPointerDown(event: Event): void {
  const root = rootEl.value
  if (
    root !== null &&
    event.target instanceof Node &&
    root.contains(event.target)
  ) {
    return
  }
  emit('close')
}

/** 视口滚动或尺寸变更时收起菜单。 */
function onViewChange(): void {
  emit('close')
}

const page = useWorkspacePage()
const isActive = ref(true)
let listeners: AbortController | null = null

/** 停止全局交互监听并清除画布悬停透视高亮。 */
function stopListening(): void {
  listeners?.abort()
  listeners = null
  emit('hoverPrim', '')
}

/** 页面失活时清理监听并关闭菜单。 */
function deactivate(): void {
  isActive.value = false
  stopListening()
  if (props.menu !== null) emit('close')
}

/** 开启菜单打开期间的全局交互监听。 */
function startListening(): void {
  stopListening()
  const controller = new AbortController()
  const on = { capture: true, signal: controller.signal }
  window.addEventListener('keydown', onKeydown, on)
  window.addEventListener('pointerdown', onPointerDown, on)
  window.addEventListener('scroll', onViewChange, on)
  window.addEventListener('resize', onViewChange, on)
  listeners = controller
}

watch(
  () => page?.active.value,
  (active) => {
    if (active === false) {
      deactivate()
      return
    }
    isActive.value = true
  },
)

watch(
  () => [props.menu, isActive.value] as const,
  ([menu, active]) => {
    measuredSize.value = null
    if (menu === null || !active) {
      stopListening()
      return
    }
    startListening()
    void nextTick(() => {
      measureMenuSize()
      itemElements()[0]?.focus()
    })
  },
  { immediate: true },
)

onActivated(() => {
  isActive.value = page?.active.value !== false
})
onDeactivated(deactivate)
onUnmounted(stopListening)
</script>

<template>
  <Teleport v-if="menu !== null && isActive" to="body">
    <div
      ref="rootEl"
      class="t2sm-menu"
      role="menu"
      aria-label="样式画布右键菜单"
      data-test="studio-context-menu"
      :style="style"
      @contextmenu.prevent
    >
      <template v-if="showOverlapSection">
        <div class="t2sm-menu__section" data-test="studio-ctx-overlap-section">
          <span>选择重叠图层</span>
          <span>{{ overlapping.length }} 层</span>
        </div>
        <button
          v-for="(layer, idx) in overlapping"
          :key="layer.primId"
          type="button"
          class="t2sm-menu__item"
          role="menuitem"
          :aria-label="`选择图元 ${layer.label}`"
          :data-prim-id="layer.primId"
          data-test="studio-ctx-overlap-item"
          @mouseenter="emit('hoverPrim', layer.primId)"
          @mouseleave="emit('hoverPrim', '')"
          @focus="emit('hoverPrim', layer.primId)"
          @blur="emit('hoverPrim', '')"
          @click="emit('pickOverlap', layer.primId)"
        >
          <span class="t2sm-menu__overlap-name">
            <span class="t2sm-menu__rank">{{ idx + 1 }}</span>
            <span class="t2sm-menu__label">{{ layer.label }}</span>
          </span>
          <span class="t2sm-menu__keys">
            {{
              layer.isLocked
                ? '已锁定 · 解锁'
                : layer.isSelected
                  ? '当前'
                  : layer.isPointerNone
                    ? '透传'
                    : ''
            }}
          </span>
        </button>
        <hr
          v-if="menu.items.length > 0"
          class="t2sm-menu__sep"
          role="separator"
        />
      </template>

      <button
        v-for="item in menu.items"
        :key="item.action"
        type="button"
        class="t2sm-menu__item"
        :class="{ 't2sm-menu__item--danger': item.danger }"
        role="menuitem"
        :disabled="item.disabled"
        :aria-label="item.label"
        :data-test="`studio-ctx-action-${item.action}`"
        @click="emit('action', item.action, menu.targetPrimId)"
      >
        <span class="t2sm-menu__label">{{ item.label }}</span>
        <span v-if="item.keys !== ''" class="t2sm-menu__keys">
          {{ item.keys }}
        </span>
      </button>
    </div>
  </Teleport>
</template>

<style scoped lang="scss">
.t2sm-menu {
  position: fixed;
  z-index: var(--z-dropdown);
  min-width: 12.5rem;
  max-width: 18rem;
  max-height: calc(100vh - 16px);
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-panel);
  box-shadow: var(--fx-shadow-menu);
  backdrop-filter: blur(12px);
  animation: dt-overlay-enter var(--motion-fast) var(--motion-ease-enter);

  &__item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    width: 100%;
    padding: 6px 10px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--ctl-fs-sm);
    text-align: left;
    cursor: pointer;

    &:hover:not(:disabled),
    &:focus-visible {
      background: rgba(var(--accent-primary-rgb), 0.14);
      color: var(--text-primary);
      outline: none;
    }

    &:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    &--danger {
      color: var(--state-danger-on-surface);

      &:hover:not(:disabled),
      &:focus-visible {
        background: rgba(var(--state-danger-rgb), 0.16);
        color: var(--state-danger-on-surface);
      }
    }
  }

  &__label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__keys {
    flex: none;
    color: var(--text-disabled);
    font-size: var(--font-size-caption);
    white-space: nowrap;
  }

  &__sep {
    height: 1px;
    margin: 4px 2px;
    border: none;
    background: var(--border-subtle);
  }

  &__section {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 10px 3px;
    color: var(--text-disabled);
    font-size: var(--font-size-caption);
    font-variant-numeric: tabular-nums;
  }

  &__overlap-name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  &__rank {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    border-radius: 3px;
    background: var(--surface-raised);
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
    font-variant-numeric: tabular-nums;
  }
}
</style>
