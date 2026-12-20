<script setup lang="ts">
/** @fileoverview 单个房间及其所属空调列表的分组卡片。 */
import type { AcUnit, Room } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtCard, DtHelpTip, DtTag } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'

import AcUnitChip from './AcUnitChip.vue'

const COUPLED_FROM = 2 // 启用热耦合提示的最少空调数量

const props = defineProps<{
  room: Room
  units: readonly AcUnit[]
  selectedIds: readonly string[]
  isSelectable: boolean
}>()

const emit = defineEmits<{
  toggle: [unit: AcUnit]
  rename: [room: Room]
  remove: [room: Room]
}>()
</script>

<template>
  <DtCard padding="sm" class="room-group min-w-0">
    <template #header>
      <div class="room-group__title">
        <span class="room-group__name">{{ props.room.name }}</span>
        <DtTag
          size="sm"
          :intent="props.units.length >= COUPLED_FROM ? 'warning' : 'neutral'"
        >
          {{ props.units.length }} 台
        </DtTag>
        <DtHelpTip
          v-if="props.units.length >= COUPLED_FROM"
          label="热耦合"
          text="同一房间内的空调运行状态会相互影响，系统按房间整体工况进行预测。"
        />
      </div>
    </template>

    <template #actions>
      <PermGuard :codes="[PERMISSION_CODES.acManage]">
        <DtButton
          variant="ghost"
          intent="neutral"
          size="sm"
          icon="pencil"
          :aria-label="`重命名房间 ${props.room.name}`"
          title="重命名房间"
          @click="emit('rename', props.room)"
        />
        <DtButton
          variant="ghost"
          intent="danger"
          size="sm"
          icon="trash"
          :aria-label="`删除房间 ${props.room.name}`"
          title="删除房间"
          @click="emit('remove', props.room)"
        />
      </PermGuard>
    </template>

    <div v-if="props.units.length > 0" class="room-group__grid">
      <AcUnitChip
        v-for="unit in props.units"
        :key="unit.id"
        :unit="unit"
        :is-selected="props.selectedIds.includes(unit.id)"
        :is-selectable="props.isSelectable"
        @toggle="emit('toggle', $event)"
      />
    </div>
    <p v-else class="room-group__empty">
      当前房间暂无空调。请在「空调台账」中添加空调，或将其他房间的空调改派至此。
    </p>
  </DtCard>
</template>

<style scoped lang="scss">
.room-group {
  &__title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    min-height: 24px;
  }

  &__name {
    color: var(--text-title);
    font-family: var(--font-display);
    font-size: 15px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__grid {
    display: grid;
    gap: 8px;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
  }

  &__empty {
    display: flex;
    align-items: center;
    margin: 0;
    min-height: 3.25rem;
    padding: 8px 12px;
    border: 1px dashed var(--border-subtle);
    border-radius: var(--radius-md);
    color: var(--text-disabled);
    font-size: 12px;
    line-height: 1.6;
  }
}
</style>
