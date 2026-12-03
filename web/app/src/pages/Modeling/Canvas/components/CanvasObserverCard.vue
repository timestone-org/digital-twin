<script setup lang="ts">
/** @fileoverview 观察卡的输入锚点、来源标识与显式读取入口。 */
import type { ModelingNodeRun, ModelingObservation } from '@dt/contracts'
import { DtButton } from '@dt/ui'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import ObservationFigure from './ObservationFigure.vue'
defineProps<{
  observation: ModelingObservation
  detail: ModelingNodeRun | undefined
  sourceName: string
  runLabel: string
  statusText: string
  hasReadError: boolean
  isSelected: boolean
  isReadonly: boolean
  canWire: boolean
}>()
const emit = defineEmits<{
  edit: []
  remove: []
  retry: []
  visibility: [visible: boolean]
}>()
const root = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | undefined
onMounted(() => {
  if (!root.value || typeof IntersectionObserver === 'undefined') {
    emit('visibility', true)
    return
  }
  observer = new IntersectionObserver(
    (entries) =>
      emit(
        'visibility',
        entries.some((entry) => entry.isIntersecting),
      ),
    { root: root.value.closest('.dt-ml-canvas') },
  )
  observer.observe(root.value)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  emit('visibility', false)
})
</script>
<template>
  <article
    ref="root"
    class="dt-observer-card"
    :class="{ 'dt-observer-card--selected': isSelected }"
    :data-observation-id="observation.id"
    :data-observation-kind="observation.kind"
  >
    <span
      class="dt-observer-card__anchor"
      :class="{ 'dt-observer-card__anchor--active': canWire }"
      :data-port-node="observation.id"
      data-port-name="observe"
      data-port-side="in"
      data-port-anchor
      title="更换观察来源"
    />
    <ObservationFigure
      :observation="observation"
      :detail="detail"
      :source-name="sourceName"
      :run-label="runLabel"
      :status-text="statusText"
    />
    <footer v-if="!isReadonly || hasReadError" @pointerdown.stop @dblclick.stop>
      <DtButton
        v-if="hasReadError"
        size="xs"
        variant="ghost"
        @click="emit('retry')"
        >重读结果</DtButton
      >
      <DtButton
        v-if="!isReadonly"
        size="xs"
        variant="ghost"
        @click="emit('edit')"
        >设置</DtButton
      >
      <DtButton
        v-if="!isReadonly"
        size="xs"
        variant="ghost"
        @click="emit('remove')"
        >移除图</DtButton
      >
    </footer>
  </article>
</template>
<style scoped lang="scss">
.dt-observer-card {
  position: relative;
  width: 20rem;
  border: 1px dashed var(--accent-primary);
  border-radius: var(--radius-md);
  background: var(--surface-panel);
  color: var(--text-primary);
}
.dt-observer-card--selected {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
.dt-observer-card__anchor {
  position: absolute;
  top: 1.25rem;
  left: -0.34rem;
  width: 0.65rem;
  height: 0.65rem;
  background: var(--surface-panel);
  border: 2px solid var(--accent-primary);
  border-radius: 50%;
  cursor: crosshair;
  z-index: 1;
}
.dt-observer-card__anchor::after {
  content: '';
  position: absolute;
  inset: -0.5rem;
}
.dt-observer-card__anchor--active {
  background: var(--state-success);
  transform: scale(1.4);
}
footer {
  display: flex;
  justify-content: flex-end;
  border-top: 1px solid var(--border-subtle);
  padding: 0.2rem 0.4rem;
}
</style>
