<script setup lang="ts">
/**
 * @fileoverview 全局原生提示接管宿主，将元素的原生 title 转为统一气泡提示展示。
 */
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'

import { useAnchoredOverlay } from '../../overlay/useAnchoredOverlay'
import {
  anchorOf,
  holdTitle,
  pointOf,
  releaseTitle,
  type HeldTitle,
} from './nativeTitle'

const props = withDefaults(
  defineProps<{
    /** 悬停后弹出提示的延迟毫秒数。 */
    delay?: number
  }>(),
  { delay: 350 },
)

const tipId = `dt-tip-${useId()}`

const anchor = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const text = ref('')

const overlay = useAnchoredOverlay({
  trigger: anchor,
  panel,
  side: () => 'top',
  align: () => 'center',
  onOutside: () => undefined,
})
const { host, style, side: placedSide, arrowOffset } = overlay

/** 当前被接管并暂存的提示信息。 */
let held: HeldTitle | null = null
let timer = 0
/** 监听目标元素提示属性变化的观察器。 */
let watcher: MutationObserver | null = null
/** 标记当前提示关联属性是否由本宿主添加。 */
let ownsDescribedby = false

/** 显示当前锚点对应的提示气泡。 */
function reveal(): void {
  timer = 0
  const el = anchor.value
  if (el === null || !el.isConnected) {
    hide()
    return
  }
  ownsDescribedby = !el.hasAttribute('aria-describedby')
  if (ownsDescribedby) el.setAttribute('aria-describedby', tipId)
  overlay.open()
}

/**
 * 接管目标元素的提示内容并安排延迟显示。
 * @param el 需要展示提示的元素
 */
function show(el: HTMLElement): void {
  if (el === anchor.value) return
  hide()
  const next = holdTitle(el)
  if (next === null) return
  held = next
  text.value = next.text
  anchor.value = el
  watcher = new MutationObserver(regrab)
  watcher.observe(el, { attributes: true, attributeFilter: ['title'] })
  if (props.delay <= 0) reveal()
  else timer = window.setTimeout(reveal, props.delay)
}

/** 隐藏提示气泡并恢复被接管元素的原始提示状态。 */
function hide(): void {
  if (timer !== 0) window.clearTimeout(timer)
  timer = 0
  watcher?.disconnect()
  watcher = null
  const el = anchor.value
  if (el !== null && ownsDescribedby) el.removeAttribute('aria-describedby')
  ownsDescribedby = false
  overlay.close()
  anchor.value = null
  text.value = ''
  releaseTitle(held)
  held = null
}

/** 在目标元素提示内容更新后重新同步展示文本。 */
function regrab(): void {
  if (held === null) return
  const next = holdTitle(held.el)
  if (next === null) return
  held = next
  text.value = next.text
}

/**
 * 根据指针或焦点事件更新当前应展示提示的目标元素。
 * @param event 指针悬停或聚焦事件
 */
function track(event: Event): void {
  const target = event.target instanceof Element ? event.target : null
  const next =
    anchorOf(target, held?.el ?? null) ?? anchorOf(pointOf(event), null)
  if (next === null) hide()
  else show(next)
}

/**
 * 响应键盘事件，在按下 Escape 时关闭当前提示。
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') hide()
}

onMounted(() => {
  document.addEventListener('pointerover', track, true)
  document.addEventListener('focusin', track, true)
  document.addEventListener('focusout', hide, true)
  document.addEventListener('keydown', onKeydown, true)
  document.documentElement.addEventListener('pointerleave', hide)
})

onBeforeUnmount(() => {
  hide()
  document.removeEventListener('pointerover', track, true)
  document.removeEventListener('focusin', track, true)
  document.removeEventListener('focusout', hide, true)
  document.removeEventListener('keydown', onKeydown, true)
  document.documentElement.removeEventListener('pointerleave', hide)
})
</script>

<template>
  <Teleport v-if="overlay.isOpen.value" :to="host">
    <span
      :id="tipId"
      ref="panel"
      class="dt-tip"
      :class="`dt-tip--${placedSide}`"
      role="tooltip"
      :style="{ ...style, '--_arrow': `${arrowOffset}px` }"
      >{{ text }}</span
    >
  </Teleport>
</template>

<style scoped lang="scss">
@use '../../styles/bubble' as bubble;

.dt-tip {
  display: block;
  max-width: 18rem;
  width: max-content;
  padding: 6px 10px;
  font-family: var(--font-sans);
  font-size: var(--ctl-hint-fs-lg);
  line-height: 1.4;
  overflow-wrap: break-word;
  pointer-events: none;

  @include bubble.bubble-surface;
  @include bubble.bubble-arrow;
  @include bubble.bubble-enter;
}
</style>
