<script setup lang="ts">
/** @fileoverview 填写人工排除原因并提交排除开机事件的弹窗。 */
import { computed, ref, watch } from 'vue'
import { STARTUP_EXCLUSION_REASON_MAX } from '@dt/contracts'
import { DtButton, DtModal, DtNotice, DtTextarea } from '@dt/ui'
import type { EventKind } from '../scripts/shutdownView'

const props = withDefaults(
  defineProps<{
    eventKind?: EventKind
    modelValue: boolean
    startedAt: string
    busy: boolean
    error: string | null
  }>(),
  { eventKind: 'startup' },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  submit: [reason: string]
}>()

const reason = ref('')
const isDirty = computed(() => reason.value !== '')
const canSubmit = computed(
  () =>
    reason.value.trim() !== '' &&
    reason.value.trim().length <= STARTUP_EXCLUSION_REASON_MAX,
)

watch(
  () => props.modelValue,
  (open) => {
    if (open) reason.value = ''
  },
  { immediate: true },
)
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :title="props.eventKind === 'shutdown' ? '排除关机事件' : '排除开机事件'"
    description="被排除的事件不参与训练，但仍留在列表里置灰显示"
    :dirty="isDirty"
    :prevent-close="props.busy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex flex-col gap-3">
      <p class="text-xs text-text-secondary">
        {{ props.eventKind === 'shutdown' ? '全停时刻' : '起始时刻' }}
        {{ startedAt }}
      </p>
      <DtTextarea
        v-model="reason"
        label="排除原因"
        required
        :disabled="props.busy"
        :maxlength="STARTUP_EXCLUSION_REASON_MAX"
        hint="请说明排除此事件的原因，例如现场检修或传感器异常。"
      />
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="props.busy"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton
        :loading="busy"
        :disabled="!canSubmit"
        @click="emit('submit', reason.trim())"
      >
        确认排除
      </DtButton>
    </template>
  </DtModal>
</template>
