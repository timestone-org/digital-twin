<script setup lang="ts">
/**
 * @fileoverview 大屏编辑器的吸附与参考线微调控件组，供顶栏弹出浮层与溢出面板共用。
 */
import type { DtSegmentedOption, DtSelectOption } from '@dt/contracts'
import { DtButton, DtSegmented, DtSelect } from '@dt/ui'

import { SNAP_STEP_PRESETS } from '@/features/dashboard/canvasSnap'
import type { SnapConfig } from '@/features/dashboard/canvasSnap'

defineProps<{
  snap: SnapConfig
}>()

const emit = defineEmits<{
  'set-snap': [patch: Partial<SnapConfig>]
}>()

const SNAP_MODES: readonly DtSegmentedOption[] = [
  { value: 'grid', label: '栅格' },
  { value: 'px', label: '像素' },
]

const STEP_OPTIONS: readonly DtSelectOption[] = SNAP_STEP_PRESETS.map(
  (step) => ({ value: String(step), label: `${step}px` }),
)

function pickMode(value: string): void {
  emit('set-snap', { mode: value === 'px' ? 'px' : 'grid' })
}

function pickStep(value: string): void {
  emit('set-snap', { step: Number(value) })
}
</script>

<template>
  <div class="snap-fields flex flex-col gap-2.5 text-xs">
    <div class="flex items-center justify-between gap-3">
      <span class="text-text-secondary">吸附总开关</span>
      <DtButton
        size="sm"
        icon="magnet"
        :pressed="snap.enabled"
        aria-label="吸附总开关"
        data-test="snap-enabled"
        @click="emit('set-snap', { enabled: !snap.enabled })"
      >
        {{ snap.enabled ? '已开启' : '已关闭' }}
      </DtButton>
    </div>

    <div class="flex items-center justify-between gap-3">
      <span class="text-text-secondary">吸附模式</span>
      <DtSegmented
        size="sm"
        aria-label="吸附模式"
        data-test="snap-mode"
        :model-value="snap.mode"
        :options="SNAP_MODES"
        @update:model-value="pickMode"
      />
    </div>

    <div
      v-if="snap.mode === 'px'"
      class="flex items-center justify-between gap-3"
    >
      <span class="text-text-secondary">像素步进</span>
      <DtSelect
        size="sm"
        class="w-24"
        aria-label="像素步进"
        data-test="snap-step"
        :model-value="String(snap.step)"
        :options="STEP_OPTIONS"
        :display="{ searchable: false }"
        @update:model-value="pickStep"
      />
    </div>

    <div class="flex items-center justify-between gap-3">
      <span class="text-text-secondary">智能参考线</span>
      <DtButton
        size="sm"
        icon="guides"
        :pressed="snap.guides"
        aria-label="智能参考线"
        data-test="snap-guides"
        @click="emit('set-snap', { guides: !snap.guides })"
      >
        {{ snap.guides ? '已开启' : '已关闭' }}
      </DtButton>
    </div>
  </div>
</template>

<style scoped lang="scss">
.snap-fields {
  min-width: 13.5rem;
}
</style>
