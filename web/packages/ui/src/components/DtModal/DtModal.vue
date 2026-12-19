<script setup lang="ts">
/**
 * @fileoverview DtModal —— 对话框。Teleport 到 body，自带焦点陷阱与 Esc 关闭。
 *
 * ⚠ 三条无障碍硬要求：打开时焦点进入弹窗、Tab 不许跑出去、关闭后焦点归还
 * 触发元素。少任何一条，键盘用户都会在弹窗打开后「焦点消失」。
 *
 * ⚠ 叠在另一个弹窗之上时必须调高 `layer`：同一层的弹窗 z-index 相同，谁在上
 * 只由 body 里的先后决定，而全局宿主（App.vue 里的确认框）挂得比页面里的弹窗
 * 早——同层的话一定是后开的那个把先挂的盖住，表现是「点了没反应」。
 *
 * ⚠ `dirty` 是给**填了一半的表单**用的：那时误关一次就是十几个字段全没了，
 * 而这两条路径都不是「我要关掉它」的意思——点弹窗外面纯属误触，一律不关；
 * Esc 可能只是习惯性动作，所以第一次只提示、再按一次才真的丢。
 * 「关闭」按钮与页面自己的取消键不在此列：那是瞄准了才点得中的目标。
 *
 * ⚠ 淡入淡出分别挂在遮罩与面板上，不挂根节点：根上的 opacity 会让遮罩的
 * backdrop-filter 在动画期间失效，结束那一帧模糊才突然出现。
 *
 * ⚠ 页面被 KeepAlive 收起时不播离场（`:css`）：那一瞬弹窗会盖在下一个页面上。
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
    /** 里面有还没提交的内容。 */
    dirty?: boolean
    /** 叠放层级。`confirm` 给二次确认——它必须盖在把它问出来的那个弹窗之上。 */
    layer?: 'modal' | 'confirm'
  }>(),
  {
    variant: 'dialog',
    width: '30rem',
    closeOnBackdrop: true,
    dirty: false,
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
/** 已经拦下过一次误关，提示条正挂着；再按一次 Esc 就放行。 */
const isGuardShown = ref(false)
const isActive = ref(true)
onActivated(() => {
  isActive.value = true
})
onDeactivated(() => {
  isActive.value = false
})
let previouslyFocused: HTMLElement | null = null

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),' +
  'select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

function close(): void {
  emit('update:modelValue', false)
}

/** 点弹窗外面：脏着就只提示，永远不关——这条路径没有一次是故意的。 */
function onBackdrop(): void {
  if (!props.closeOnBackdrop) return
  if (props.dirty) {
    isGuardShown.value = true
    return
  }
  close()
}

/** Esc：脏着且还没提示过就先提示一次，再按才关。 */
function onEscape(): void {
  if (props.dirty && !isGuardShown.value) {
    isGuardShown.value = true
    return
  }
  close()
}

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

function focusables(): HTMLElement[] {
  return Array.from(
    panel.value?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [],
  ).filter(isFocusableVisible)
}

/**
 * 叠着的弹窗里此刻在最上面的那个：确认层压过普通层，同层后挂的在上；
 * 正在离场的不算。
 */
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
 * 焦点掉到 body 上时（手里那颗按钮在保存中变成 disabled）键盘事件不再经过
 * 弹窗根节点：由最上面那层接住 Esc，并把 Tab 拉回弹窗里。
 */
function onStrayKeydown(event: KeyboardEvent): void {
  const active = document.activeElement
  if (active !== null && active !== document.body) return
  if (isImeKeydown(event) || topmostModal() !== root.value) return
  if (event.key === 'Escape') {
    onEscape()
    return
  }
  if (event.key !== 'Tab') return
  event.preventDefault()
  const items = focusables()
  ;((event.shiftKey ? items.at(-1) : items[0]) ?? panel.value)?.focus()
}

/** 焦点陷阱：Tab 到末尾回到首项，Shift+Tab 到首项回到末项。 */
function onKeydown(event: KeyboardEvent): void {
  if (isImeKeydown(event)) return
  if (event.key === 'Escape') {
    event.stopPropagation()
    onEscape()
    return
  }
  if (event.key !== 'Tab') return
  const items = focusables()
  const first = items[0]
  const last = items[items.length - 1]
  if (!first || !last) {
    // ⚠ 弹窗内无可见可聚焦元素时仍须拦住 Tab，避免焦点逃逸到背景页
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
    // 重开一次就重新拦一次：上一次的「再按一次就丢」不该跨着一次打开继续有效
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
  // ⚠ 父级 v-if 控制挂载时一上来就是打开态，不立即跑一次焦点就进不了弹窗
  { immediate: true },
)

// 组件在弹窗开着时被卸载（路由切走）也要把焦点还回去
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
          <slot name="header" :close="close">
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
                @click="close"
              />
            </header>
          </slot>

          <!-- 提示挂在正文外面：正文能滚，滚下去之后这条就看不见了 -->
          <p v-if="isGuardShown && dirty" class="dt-modal__guard" role="alert">
            存在未提交的更改。点击窗口外部将保留当前内容，再按一次 Esc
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

  // 长名称最多两行，全名在悬浮提示里：再多就把正文整段往下顶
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

// 根节点上没有属性在变，这两条时长是写给 Vue 读的：它只看根节点来决定等多久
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
  // 离场期间不再接指针：点击要落到下面的页面上，而不是一个正在消失的遮罩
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
