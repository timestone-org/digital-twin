<script setup lang="ts">
/**
 * @fileoverview DtTooltip 悬停与聚焦提示组件，用于展示只读辅助说明气泡。
 */
import { computed, ref, useId, watch } from 'vue'
import { useAnchoredOverlay } from '../../overlay/useAnchoredOverlay'
import type { DtOverlaySide } from '../../overlay/placement'

const props = withDefaults(
  defineProps<{
    content?: string | undefined
    side?: DtOverlaySide | undefined
    disabled?: boolean | undefined
  }>(),
  { side: 'top', disabled: false },
)

defineSlots<{
  default?: (props: { describedby: string | undefined }) => unknown
}>()

const tipId = `dt-tooltip-${useId()}`

const trigger = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)

const overlay = useAnchoredOverlay({
  trigger,
  panel,
  side: () => props.side,
  align: () => 'center',
  onOutside: () => undefined,
})
const { host, style, side: placedSide, arrowOffset } = overlay

const hasContent = computed(
  () => !props.disabled && (props.content ?? '') !== '',
)

/** 有可展示内容时返回关联的提示节点标识。 */
const describedby = computed(() => (hasContent.value ? tipId : undefined))

/** 在存在有效提示内容时打开气泡。 */
function show(): void {
  if (hasContent.value) overlay.open()
}

/**
 * 在提示展开状态下响应 Escape 并关闭气泡。
 * @param event 键盘事件
 */
function closeFromEscape(event: KeyboardEvent): void {
  if (!overlay.isOpen.value) return
  event.stopPropagation()
  overlay.close()
}

watch(hasContent, (available) => {
  if (!available) overlay.close()
})
</script>

<template>
  <span
    ref="trigger"
    class="dt-tooltip"
    :aria-describedby="describedby"
    @mouseenter="show"
    @mouseleave="overlay.close()"
    @focusin="show"
    @focusout="overlay.close()"
    @keydown.escape="closeFromEscape"
  >
    <slot :describedby="describedby" />
    <Teleport v-if="overlay.isOpen.value" :to="host">
      <span
        :id="tipId"
        ref="panel"
        class="dt-tooltip__bubble"
        :class="`dt-tooltip__bubble--${placedSide}`"
        role="tooltip"
        :style="{ ...style, '--_arrow': `${arrowOffset}px` }"
      >
        {{ content }}
      </span>
    </Teleport>
  </span>
</template>

<style scoped lang="scss">
@use '../../styles/bubble' as bubble;

.dt-tooltip {
  display: inline-flex;

  &__bubble {
    display: block;
    max-width: min(18rem, calc(100vw - 16px));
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
}
</style>
