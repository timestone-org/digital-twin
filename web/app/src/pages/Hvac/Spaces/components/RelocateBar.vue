<script setup lang="ts">
/** @fileoverview 批量改派工具栏，用于将已选空调统一迁移到目标房间。 */
import { ref, watch } from 'vue'
import type { DtSelectOption } from '@dt/contracts'
import { DtButton, DtSelect } from '@dt/ui'

const props = defineProps<{
  count: number
  roomOptions: readonly DtSelectOption[]
  isBusy: boolean
}>()

const emit = defineEmits<{
  relocate: [roomId: string]
  clear: []
}>()

const targetRoomId = ref('')

watch(
  () => props.roomOptions,
  () => {
    targetRoomId.value = ''
  },
)
</script>

<template>
  <div class="relocate-bar">
    <span class="relocate-bar__count">已选 {{ props.count }} 台</span>
    <div class="relocate-bar__picker">
      <DtSelect
        v-model="targetRoomId"
        size="sm"
        aria-label="目标房间"
        :options="props.roomOptions"
        :disabled="props.isBusy"
      />
    </div>
    <DtButton
      size="sm"
      :loading="props.isBusy"
      :disabled="targetRoomId === ''"
      @click="emit('relocate', targetRoomId)"
    >
      确认改派
    </DtButton>
    <DtButton
      variant="ghost"
      intent="neutral"
      size="sm"
      :disabled="props.isBusy"
      @click="emit('clear')"
    >
      取消选择
    </DtButton>
  </div>
</template>

<style scoped lang="scss">
.relocate-bar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--accent-primary);
  border-radius: var(--card-radius);
  background: rgba(var(--accent-primary-rgb), 0.1);

  &__count {
    color: var(--text-title);
    font-weight: 600;
  }

  &__picker {
    width: 12rem;
  }
}
</style>
