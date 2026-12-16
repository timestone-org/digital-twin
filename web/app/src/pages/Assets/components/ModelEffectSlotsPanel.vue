<script setup lang="ts">
/**
 * @fileoverview 模型特效编排台的插件叠加槽位列表与整体坐标对齐面板。
 */
import {
  DtButton,
  DtIconButton,
  DtNumberInput,
  DtSelect,
  DtSwitch,
  DtTag,
} from '@dt/ui'

import type {
  DraftCoordTransform,
  DraftPluginSlot,
} from '../scripts/modelEffectComposer'

const props = defineProps<{
  slots: readonly DraftPluginSlot[]
  activeSlotKey: string
  addPluginSlug: string
  addPluginOptions: readonly { value: string; label: string }[]
  coordTransform: DraftCoordTransform
}>()

const emit = defineEmits<{
  'update:addPluginSlug': [slug: string]
  'update:activeSlotKey': [key: string]
  'update:coordTransform': [next: DraftCoordTransform]
  add: []
  remove: [key: string]
  toggle: [key: string, enabled: boolean]
}>()

function setPos(axis: 0 | 1 | 2, val: number | undefined): void {
  const pos: [number, number, number] = [...props.coordTransform.position]
  pos[axis] = val ?? 0
  emit('update:coordTransform', { ...props.coordTransform, position: pos })
}

function setScale(val: number | undefined): void {
  emit('update:coordTransform', { ...props.coordTransform, scale: val ?? 1 })
}
</script>

<template>
  <div class="flex flex-col gap-2.5">
    <section class="dt-slots-panel">
      <div class="flex items-end gap-2">
        <DtSelect
          :model-value="addPluginSlug"
          class="min-w-0 flex-1"
          label="叠加已发布特效插件"
          :options="addPluginOptions"
          size="sm"
          @update:model-value="emit('update:addPluginSlug', $event)"
        />
        <DtButton
          size="sm"
          icon="plus"
          :disabled="addPluginSlug === ''"
          @click="emit('add')"
        >
          添加
        </DtButton>
      </div>

      <div v-if="slots.length > 0" class="flex flex-col gap-1.5">
        <div
          v-for="slot in slots"
          :key="slot.key"
          class="dt-slots-panel__row"
          :class="{ 'is-active': slot.key === activeSlotKey }"
        >
          <DtButton
            size="sm"
            variant="ghost"
            class="min-w-0 flex-1 justify-start!"
            @click="emit('update:activeSlotKey', slot.key)"
          >
            {{ slot.label }}
          </DtButton>
          <DtTag mono size="sm">v{{ slot.pluginVersion }}</DtTag>
          <DtSwitch
            :model-value="slot.defaultEnabled"
            size="sm"
            aria-label="默认启用"
            @update:model-value="emit('toggle', slot.key, $event)"
          />
          <DtIconButton
            icon="trash"
            label="移除插件"
            variant="ghost"
            intent="danger"
            size="sm"
            @click="emit('remove', slot.key)"
          />
        </div>
      </div>
      <p v-else class="m-0 text-xs text-text-secondary">
        请选择上方任意已发布插件并点击「添加」。
      </p>
    </section>

    <section class="dt-slots-panel">
      <h3 class="m-0 text-xs font-semibold text-text-primary">
        整体坐标对齐（可选）
      </h3>
      <div class="grid grid-cols-4 gap-1.5">
        <DtNumberInput
          :model-value="coordTransform.position[0]"
          label="偏移 X"
          size="sm"
          :range="{ min: -10000, max: 10000, step: 0.1 }"
          @update:model-value="setPos(0, $event)"
        />
        <DtNumberInput
          :model-value="coordTransform.position[1]"
          label="偏移 Y"
          size="sm"
          :range="{ min: -10000, max: 10000, step: 0.1 }"
          @update:model-value="setPos(1, $event)"
        />
        <DtNumberInput
          :model-value="coordTransform.position[2]"
          label="偏移 Z"
          size="sm"
          :range="{ min: -10000, max: 10000, step: 0.1 }"
          @update:model-value="setPos(2, $event)"
        />
        <DtNumberInput
          :model-value="coordTransform.scale"
          label="缩放"
          size="sm"
          :range="{ min: 0.01, max: 1000, step: 0.1 }"
          @update:model-value="setScale($event)"
        />
      </div>
    </section>
  </div>
</template>

<style scoped lang="scss">
.dt-slots-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);

  &__row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-base);

    &.is-active {
      border-color: var(--border-focus);
    }
  }
}
</style>
