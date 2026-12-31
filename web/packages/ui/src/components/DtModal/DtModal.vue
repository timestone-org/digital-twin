<script setup lang="ts">
/**
 * @fileoverview 模态对话框组件，支持焦点陷阱、层级叠放、关闭拦截与未保存更改防护。
 */
import {
  type CSSProperties,
  watchEffect,
  nextTick,
  onActivated,
  onDeactivated,
  onBeforeUnmount,
  ref,
  watch,
} from 'vue'
import DtButton from '../DtButton/DtButton.vue'
import { applyScopedTheme } from '@dt/tokens'
import { useOverlayTheme } from '../../overlay/overlayTheme'
import { isImeKeydown } from '../../shared/ime'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title: string
    description?: string | undefined
    variant?: 'dialog' | 'drawer' | 'dashboard'
    inheritTheme?: boolean
    panelStyle?: CSSProperties | undefined
    width?: string
    closeOnBackdrop?: boolean
    /** 是否存在未提交内容。 */
    dirty?: boolean
    /** 是否阻止遮罩、按键与头部关闭动作。 */
    preventClose?: boolean
    /** 弹窗叠放层级。 */
    layer?: 'modal' | 'confirm'
  }>(),
  {
    variant: 'dialog',
    width: '30rem',
    closeOnBackdrop: true,
    dirty: false,
    preventClose: false,
    layer: 'modal',
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const root = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const overlayTheme = useOverlayTheme()
watchEffect((onCleanup) => {
  const host = root.value
  if (!props.inheritTheme || !host) return
  applyScopedTheme(host, overlayTheme())
  onCleanup(() => applyScopedTheme(host, null))
})
const isGuardShown = ref(false)
const isActive = ref(true)
onActivated(() => {
  isActive.value = true
})
onDeactivated(() => {
  isActive.value = false
})
let previouslyFocused: HTMLElement | null = null

// 弹窗内可聚焦元素选择器
const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),' +
  'select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

/**
 * 统一处理弹窗关闭请求，依次执行禁止关闭拦截与未提交更改守卫。
 * @param source 触发关闭的交互来源
 */
function requestClose(source: 'backdrop' | 'dismiss'): void {
  if (props.preventClose) return
  if (source === 'backdrop' && !props.closeOnBackdrop) return
  if (props.dirty && (source === 'backdrop' || !isGuardShown.value)) {
    isGuardShown.value = true
    return
  }
  emit('update:modelValue', false)
}

/** 处理遮罩层点击触发的关闭请求。 */
function onBackdrop(): void {
  requestClose('backdrop')
}

/** 处理 Esc 按键或头部关闭动作触发的关闭请求。 */
function onDismiss(): void {
  requestClose('dismiss')
}

/**
 * 判断候选元素是否可见且允许聚焦。
 * @param el 待检查元素
 */
function isFocusableVisible(el: HTMLElement): boolean {
  if (el.closest('[hidden], [inert]') !== null) return false
  let current: HTMLElement | null = el
  while (current !== null && current !== panel.value) {
    if (current.style.display === 'none') return false
    const style = getComputedStyle(current)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    current = current.parentElement
  }
  return true
}

/** 获取弹窗面板内所有可见的可聚焦元素。 */
function focusables(): HTMLElement[] {
  return Array.from(
    panel.value?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [],
  ).filter(isFocusableVisible)
}

/** 返回当前处于最顶层的已打开对话框节点。 */
function topmostModal(): Element | undefined {
  const open = Array.from(document.querySelectorAll('.dt-modal')).filter(
    (node) =>
      node instanceof HTMLElement &&
      node.style.display !== 'none' &&
      !node.classList.contains('dt-modal-leave-active'),
  )
  const confirms = open.filter((node) =>
    node.classList.contains('dt-modal--confirm'),
  )
  return (confirms.length > 0 ? confirms : open).at(-1)
}

/**
 * 处理焦点落到文档主体时的游离键盘事件。
 * @param event 键盘事件对象
 */
function onStrayKeydown(event: KeyboardEvent): void {
  const active = document.activeElement
  if (active !== null && active !== document.body) return
  if (isImeKeydown(event) || topmostModal() !== root.value) return
  if (event.key === 'Escape') {
    onDismiss()
    return
  }
  if (event.key !== 'Tab') return
  event.preventDefault()
  const items = focusables()
  ;((event.shiftKey ? items.at(-1) : items[0]) ?? panel.value)?.focus()
}

/**
 * 处理弹窗内的 Esc 关闭与 Tab 焦点循环。
 * @param event 键盘事件对象
 */
function onKeydown(event: KeyboardEvent): void {
  if (isImeKeydown(event)) return
  if (event.key === 'Escape') {
    event.stopPropagation()
    onDismiss()
    return
  }
  if (event.key !== 'Tab') return
  const items = focusables()
  const first = items[0]
  const last = items[items.length - 1]
  if (!first || !last) {
    event.preventDefault()
    panel.value?.focus()
    return
  }
  const active = document.activeElement
  if (event.shiftKey && (active === first || active === panel.value)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}

watch(
  () => props.modelValue && isActive.value,
  async (open) => {
    isGuardShown.value = false
    if (open) {
      document.addEventListener('keydown', onStrayKeydown)
      previouslyFocused = document.activeElement as HTMLElement | null
      await nextTick()
      ;(focusables()[0] ?? panel.value)?.focus()
      return
    }
    document.removeEventListener('keydown', onStrayKeydown)
    previouslyFocused?.focus()
    previouslyFocused = null
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onStrayKeydown)
  previouslyFocused?.focus()
})
</script>

<template>
  <Teleport to="body">
    <Transition name="dt-modal" appear :css="isActive">
      <div
        v-if="modelValue"
        v-show="isActive"
        ref="root"
        class="dt-modal"
        :class="[`dt-modal--${layer}`, `dt-modal--${variant}`]"
        @keydown="onKeydown"
      >
        <div class="dt-modal__backdrop" @click="onBackdrop" />
        <div
          ref="panel"
          class="dt-modal__panel"
          :style="[panelStyle, { width }]"
          role="dialog"
          aria-modal="true"
          :aria-label="title"
          tabindex="-1"
        >
          <slot name="header" :close="onDismiss">
            <header class="dt-modal__head">
              <div>
                <h2 class="dt-modal__title" :title="title">{{ title }}</h2>
                <p v-if="description" class="dt-modal__desc">
                  {{ description }}
                </p>
              </div>
              <DtButton
                variant="ghost"
                intent="neutral"
                size="sm"
                icon="close"
                aria-label="关闭"
                :disabled="preventClose"
                @click="onDismiss"
              />
            </header>
          </slot>

          <p v-if="isGuardShown && dirty" class="dt-modal__guard" role="alert">
            存在未提交的更改。点击窗口外部将保留当前内容，再次点击关闭或按 Esc
            将放弃更改并关闭窗口。
          </p>

          <div class="dt-modal__body"><slot /></div>

          <footer v-if="$slots.footer" class="dt-modal__foot">
            <slot name="footer" />
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped lang="scss">
@use '../../styles/dashboard-dialog' as dashboard;
.dt-modal {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;

  &--modal {
    z-index: var(--z-modal);
  }

  &--dialog {
    overflow-wrap: anywhere;

    .dt-modal__head {
      background: linear-gradient(105deg, var(--surface-raised), transparent);
    }
  }

  &--confirm {
    z-index: var(--z-confirm);
  }

  &__backdrop {
    position: absolute;
    inset: 0;
    background: var(--fx-scrim);
    backdrop-filter: blur(2px);
  }

  &__panel {
    position: relative;
    display: flex;
    flex-direction: column;
    max-width: 100%;
    max-height: 100%;
    overflow: hidden;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    background:
      linear-gradient(var(--surface-overlay), var(--surface-overlay)),
      var(--surface-base);
    box-shadow: var(--fx-shadow-modal);
    font-size: var(--font-size-body);
    line-height: var(--line-height-body);
  }

  &__head {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 20px;
    border-bottom: 1px solid var(--border-subtle);

    > div {
      min-width: 0;
      overflow-wrap: anywhere;
    }
  }

  &__title {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--font-size-dialog);
    line-height: var(--line-height-heading);
    font-weight: 600;
    color: var(--text-title);
  }

  &__desc {
    margin: 4px 0 0;
    font-size: var(--font-size-compact);
    color: var(--text-secondary);
  }

  &__guard {
    flex-shrink: 0;
    margin: 0;
    padding: 8px 20px;
    border-bottom: 1px solid var(--border-subtle);
    background: color-mix(in srgb, var(--state-warning) 12%, transparent);
    color: var(--state-warning-on-surface);
    font-size: var(--font-size-compact);
  }

  &__body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 18px 20px;
  }

  &__foot {
    display: flex;
    flex-shrink: 0;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    padding: 14px 20px;
    border-top: 1px solid var(--border-subtle);
    background: var(--surface-panel);

    > :deep(.dt-btn:not(.dt-btn--icon-only)) {
      min-inline-size: 4.5rem;
      max-inline-size: 100%;
    }
  }

  @media (max-width: 640px), (max-height: 600px) {
    padding: 12px;

    &__head,
    &__body,
    &__foot {
      padding: 12px;
    }
  }
}

.dt-modal-enter-active {
  transition-duration: var(--motion-enter);

  .dt-modal__backdrop {
    transition: opacity var(--motion-enter) linear;
  }

  .dt-modal__panel {
    transition:
      opacity var(--motion-enter) var(--motion-ease-enter),
      transform var(--motion-enter) var(--motion-ease-enter);
  }
}

.dt-modal-leave-active {
  transition-duration: var(--motion-exit);
  pointer-events: none;

  .dt-modal__backdrop {
    transition: opacity var(--motion-exit) linear;
  }

  .dt-modal__panel {
    transition:
      opacity var(--motion-exit) var(--motion-ease-exit),
      transform var(--motion-exit) var(--motion-ease-exit);
  }
}

.dt-modal-enter-from,
.dt-modal-leave-to {
  .dt-modal__backdrop {
    opacity: 0;
  }

  .dt-modal__panel {
    opacity: 0;
    transform: translateY(8px);
  }
}

.dt-modal--drawer {
  align-items: stretch;
  justify-content: flex-start;
  padding: 0;

  .dt-modal__backdrop {
    background: color-mix(in srgb, var(--fx-scrim) 72%, transparent);
    backdrop-filter: none;
  }

  .dt-modal__panel {
    border: 0;
    border-radius: 0;
    background: var(--surface-base);
  }

  .dt-modal__body {
    padding: 0;
  }

  &.dt-modal-enter-from .dt-modal__panel,
  &.dt-modal-leave-to .dt-modal__panel {
    transform: translateX(-24px);
  }
}

.dt-modal--dashboard {
  .dt-modal__backdrop {
    background: color-mix(in srgb, var(--surface-base) 45%, transparent);
    backdrop-filter: blur(8px) saturate(0.85);
  }
  .dt-modal__panel {
    @include dashboard.frame;
  }
  .dt-modal__head {
    @include dashboard.head;
    flex: none;
    position: relative;
    > div {
      display: flex;
      align-items: baseline;
      gap: 14px;
    }
    > button {
      position: absolute;
      right: 10px;
      top: 8px;
      width: 24px;
      height: 24px;
      min-height: 0;
      padding: 0;
    }
  }
  .dt-modal__title {
    display: block;
    font-family: inherit;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .dt-modal__desc {
    margin: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .dt-modal__body {
    padding: 0;
  }
}
</style>
