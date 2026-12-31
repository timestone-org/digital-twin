<script setup lang="ts">
/** @fileoverview 车间与房间新建或重命名共用的名称输入弹窗。 */
import { computed, ref, watch } from 'vue'
import { DtButton, DtInput, DtModal, DtNotice } from '@dt/ui'

const props = defineProps<{
  modelValue: boolean
  title: string
  description: string
  initial: string
  isBusy: boolean
  error: string | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  submit: [name: string]
}>()

const name = ref('')
const isDirty = computed(() => name.value !== props.initial)

watch(
  () => props.modelValue,
  (open) => {
    if (open) name.value = props.initial
  },
  { immediate: true },
)

/** 校验非空名称并提交表单。 */
function onSubmit(): void {
  if (props.isBusy) return
  const trimmed = name.value.trim()
  if (trimmed !== '') emit('submit', trimmed)
}
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :title="props.title"
    :description="props.description"
    :dirty="isDirty"
    :prevent-close="props.isBusy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <form class="flex flex-col gap-4" @submit.prevent="onSubmit">
      <DtInput v-model="name" label="名称" required :disabled="props.isBusy" />
      <DtNotice v-if="props.error" intent="danger">{{ props.error }}</DtNotice>
    </form>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="props.isBusy"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton
        :loading="props.isBusy"
        :disabled="name.trim() === ''"
        @click="onSubmit"
      >
        保存
      </DtButton>
    </template>
  </DtModal>
</template>
