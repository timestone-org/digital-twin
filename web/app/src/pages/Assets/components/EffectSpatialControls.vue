<script setup lang="ts">
/**
 * @fileoverview 特效舞台空间定位控制条：一键贴合模型、锚点预设、坐标轴/包围盒开关与折叠式坐标微调。
 */
import type { EffectAnchorPreset, StageCoordTransform } from '@dt/three-core'
import { DtButton, DtDisclosure, DtNumberInput } from '@dt/ui'
import { computed } from 'vue'

// 锚点预设按钮列表
const ANCHOR_ITEMS: readonly { key: EffectAnchorPreset; label: string }[] = [
  { key: 'bottom', label: '底部' },
  { key: 'center', label: '居中' },
  { key: 'top', label: '顶部' },
  { key: 'front', label: '前方' },
]

const props = defineProps<{
  coordTransform: StageCoordTransform | null
  hasModel: boolean
  showAxes: boolean
  showBbox: boolean
}>()

const emit = defineEmits<{
  autoFit: []
  anchorPreset: [preset: EffectAnchorPreset]
  toggleAxes: []
  toggleBbox: []
  'update:coordTransform': [next: StageCoordTransform]
}>()

const current = computed<StageCoordTransform>(
  () =>
    props.coordTransform ?? {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: 1,
    },
)

/**
 * 更新指定坐标轴的位置偏移值。
 * @param axis 坐标轴下标
 * @param val 新的偏移值
 */
function setPos(axis: 0 | 1 | 2, val: number | undefined): void {
  const pos: [number, number, number] = [...current.value.position]
  pos[axis] = val ?? 0
  emit('update:coordTransform', { ...current.value, position: pos })
}

/**
 * 更新整体缩放比例。
 * @param val 新的缩放比例
 */
function setScale(val: number | undefined): void {
  emit('update:coordTransform', { ...current.value, scale: val ?? 1 })
}
</script>

<template>
  <section class="dt-spatial-bar">
    <div class="flex flex-wrap items-center gap-1.5">
      <DtButton
        size="sm"
        variant="soft"
        icon="maximize"
        :disabled="!hasModel"
        @click="emit('autoFit')"
      >
        一键贴合模型
      </DtButton>
      <DtButton
        v-for="item in ANCHOR_ITEMS"
        :key="item.key"
        size="sm"
        variant="outline"
        :disabled="!hasModel"
        @click="emit('anchorPreset', item.key)"
      >
        {{ item.label }}
      </DtButton>
      <DtButton
        size="sm"
        variant="ghost"
        icon="guides"
        :pressed="showAxes"
        @click="emit('toggleAxes')"
      >
        坐标轴
      </DtButton>
      <DtButton
        size="sm"
        variant="ghost"
        icon="square"
        :pressed="showBbox"
        @click="emit('toggleBbox')"
      >
        包围盒
      </DtButton>
    </div>

    <DtDisclosure title="整体坐标微调（高级）" :default-open="false">
      <fieldset class="dt-spatial-bar__coords">
        <legend class="sr-only">整体坐标偏移与缩放</legend>
        <div class="grid grid-cols-4 gap-1.5">
          <DtNumberInput
            :model-value="current.position[0]"
            label="偏移 X"
            size="sm"
            :steppers="false"
            :range="{ min: -10000, max: 10000, step: 0.1 }"
            @update:model-value="setPos(0, $event)"
          />
          <DtNumberInput
            :model-value="current.position[1]"
            label="偏移 Y"
            size="sm"
            :steppers="false"
            :range="{ min: -10000, max: 10000, step: 0.1 }"
            @update:model-value="setPos(1, $event)"
          />
          <DtNumberInput
            :model-value="current.position[2]"
            label="偏移 Z"
            size="sm"
            :steppers="false"
            :range="{ min: -10000, max: 10000, step: 0.1 }"
            @update:model-value="setPos(2, $event)"
          />
          <DtNumberInput
            :model-value="current.scale"
            label="缩放"
            size="sm"
            :steppers="false"
            :range="{ min: 0.01, max: 1000, step: 0.1 }"
            @update:model-value="setScale($event)"
          />
        </div>
      </fieldset>
    </DtDisclosure>
  </section>
</template>

<style scoped lang="scss">
.dt-spatial-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  --disclosure-pad-x: 4px;

  &__coords {
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
}
</style>
