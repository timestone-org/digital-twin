<script setup lang="ts">
/**
 * @fileoverview 点击展开的锚定浮层原语组件，支持受控与非受控开合及焦点管理。
 */
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useAnchoredOverlay } from '../../overlay/useAnchoredOverlay'
import type { DtOverlayAlign, DtOverlaySide } from '../../overlay/placement'

// 面板内可聚焦元素选择器
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const props = withDefaults(
  defineProps<{
    /** 受控开合状态。 */
    open?: boolean | undefined
    side?: DtOverlaySide | undefined
    align?: DtOverlayAlign | undefined
    disabled?: boolean | undefined
    /** 浮层面板的可访问名称。 */
    panelLabel?: string | undefined
  }>(),
  { open: undefined, side: 'bottom', align: 'center', disabled: false },
)

const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const panelId = `dt-popover-${useId()}`

const trigger = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)

const overlay = useAnchoredOverlay({
  trigger,
  panel,
  side: () => props.side,
  align: () => props.align,
  onOutside: () => {
    requestClose()
  },
})
const { host, style, side: placedSide, arrowOffset } = overlay

const isControlled = computed(() => typeof props.open === 'boolean')
const isOpen = computed(() =>
  isControlled.value ? props.open === true : overlay.isOpen.value,
)

let restoreFocusTo: HTMLElement | null = null

/** 将焦点移入浮层面板内首个可聚焦元素或面板本身。 */
function focusIntoPanel(): void {
  void nextTick(() => {
    const node = panel.value
    ;(node?.querySelector<HTMLElement>(FOCUSABLE) ?? node)?.focus()
  })
}

/** 关闭浮层时将焦点归还给打开前记录的元素。 */
function restoreFocus(): void {
  restoreFocusTo?.focus()
  restoreFocusTo = null
}

/** 请求打开浮层面板。 */
function requestOpen(): void {
  if (props.disabled || isOpen.value) return
  emit('update:open', true)
  if (isControlled.value) return
  restoreFocusTo = document.activeElement as HTMLElement | null
  overlay.open()
  focusIntoPanel()
}

/** 请求关闭浮层面板。 */
function requestClose(): void {
  if (!isOpen.value) return
  emit('update:open', false)
  if (isControlled.value) return
  overlay.close()
  restoreFocus()
}

/**
 * 响应 Esc 按键并在已展开时关闭浮层。
 * @param event 键盘事件对象
 */
function closeFromEscape(event: KeyboardEvent): void {
  if (!isOpen.value) return
  event.stopPropagation()
  requestClose()
}

/** 切换浮层开合状态。 */
function toggle(): void {
  if (isOpen.value) requestClose()
  else requestOpen()
}

watch(
  () => isOpen.value,
  (next) => {
    if (!isControlled.value) return
    if (next) {
      restoreFocusTo = document.activeElement as HTMLElement | null
      overlay.open()
      focusIntoPanel()
    } else {
      overlay.close()
      restoreFocus()
    }
  },
  { immediate: true },
)

defineExpose({ open: requestOpen, close: requestClose, toggle })
</script>

<template>
  <span ref="trigger" class="dt-popover" @keydown.escape="closeFromEscape">
    <slot
      :toggle="toggle"
      :open="requestOpen"
      :close="requestClose"
      :is-open="isOpen"
      :panel-id="panelId"
    />
    <Teleport v-if="isOpen" :to="host">
      <div
        :id="panelId"
        ref="panel"
        class="dt-popover__panel"
        :class="`dt-popover__panel--${placedSide}`"
        role="dialog"
        :aria-label="panelLabel"
        tabindex="-1"
        :style="{ ...style, '--_arrow': `${arrowOffset}px` }"
        @keydown.escape="closeFromEscape"
      >
        <slot name="content" :close="requestClose" />
      </div>
    </Teleport>
  </span>
</template>

<style scoped lang="scss">
@use '../../styles/bubble' as bubble;
@use '../../styles/control' as ctl;

.dt-popover {
  display: inline-flex;

  &__panel {
    width: max-content;
    max-width: min(22rem, 100vw - 16px);
    padding: 10px 12px;
    font-size: var(--ctl-fs-sm);
    line-height: 1.5;

    @include bubble.bubble-surface(var(--radius-md));
    @include bubble.bubble-arrow;
    @include bubble.bubble-enter;
    @include ctl.focus-ring;
  }
}
</style>
