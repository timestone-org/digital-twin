<script setup lang="ts">
/**
 * @fileoverview 操作按钮模块渲染组件，依据配置展示按钮并在点击时派发联动事件。
 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { DtIcon } from '@dt/ui'
import ContourFrame from './ContourFrame.vue'
import { computed } from 'vue'

import { readButtonSpec } from './look'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const spec = computed(() => readButtonSpec(props.config))

/** 在按钮可用时触发点击联动事件。 */
function onClick(): void {
  if (spec.value.isDisabled) return
  const value = spec.value.linkValue
  emit(
    'interaction',
    value === '' ? { event: 'click' } : { event: 'click', value },
  )
}
</script>

<template>
  <div class="dt-button-host" :style="spec.hostStyle">
    <button
      type="button"
      class="dt-button"
      :class="spec.classes"
      :style="spec.vars"
      :disabled="spec.isDisabled"
      :title="spec.hint === '' ? undefined : spec.hint"
      :aria-label="spec.ariaLabel"
      @click="onClick"
    >
      <ContourFrame
        v-if="spec.contour"
        :shape="spec.contour.shape"
        :corner="spec.contour.cut || spec.contour.radius"
      />
      <i v-if="spec.isHud" class="dt-button__deco" aria-hidden="true" />
      <i v-if="spec.hasSweep" class="dt-button__sweep" aria-hidden="true" />
      <DtIcon
        v-if="spec.icon !== ''"
        :name="spec.icon"
        :size="spec.iconSize"
        class="dt-button__icon"
      />
      <span v-if="spec.hasLabel" class="dt-button__label">
        <span class="dt-button__text">{{ spec.text }}</span>
        <span v-if="spec.subText !== ''" class="dt-button__sub">{{
          spec.subText
        }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped lang="scss">
@use './variants';

.dt-button-host {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.dt-button {
  position: relative;
  display: inline-flex;
  max-width: 100%;
  max-height: 100%;
  box-sizing: border-box;
  align-items: center;
  justify-content: center;
  padding: var(--btn-py) var(--btn-px);
  border: var(--btn-border-w) solid transparent;
  border-radius: var(--btn-radius);
  cursor: pointer;
  font-family: inherit;
  font-size: var(--btn-font-size);
  font-weight: var(--btn-weight);
  gap: var(--btn-gap);
  letter-spacing: var(--btn-tracking);
  line-height: 1.2;
  overflow: hidden;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    color 0.18s ease,
    box-shadow 0.18s ease,
    filter 0.18s ease,
    transform 0.12s ease;
  user-select: none;
}

.dt-button--fill {
  width: 100%;
  height: 100%;
}

.dt-button--icon-only {
  padding: var(--btn-py);
}

.dt-button:focus-visible {
  outline: 2px solid var(--btn-accent);
  outline-offset: 2px;
}

.dt-button:disabled {
  cursor: not-allowed;
  filter: grayscale(0.4);
  opacity: 0.45;
}

.dt-button__label {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: inherit;
  gap: 2px;
}

.dt-button__text,
.dt-button__sub {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dt-button__sub {
  font-size: 0.72em;
  font-weight: 400;
  opacity: 0.75;
}

.dt-button__icon {
  flex: none;
}

.dt-button--icon-right {
  flex-direction: row-reverse;
}

.dt-button--icon-top {
  flex-direction: column;
}
</style>
