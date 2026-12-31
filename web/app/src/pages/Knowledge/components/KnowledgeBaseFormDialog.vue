<script setup lang="ts">
/**
 * @fileoverview 知识库名称与描述表单。
 */
import { computed, ref, watch } from 'vue'
import { DtButton, DtInput, DtModal, DtNotice, DtTextarea } from '@dt/ui'

const props = defineProps<{
  modelValue: boolean
  isBusy: boolean
  initial?: { name: string; description: string }
  /** 服务端返回的保存失败原因。 */
  error: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  submit: [name: string, description: string]
}>()

const name = ref('')
const description = ref('')

const isDirty = computed(() =>
  props.initial
    ? name.value !== props.initial.name ||
      description.value !== props.initial.description
    : name.value.trim() !== '' || description.value.trim() !== '',
)

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      name.value = props.initial?.name ?? ''
      description.value = props.initial?.description ?? ''
    }
  },
  { immediate: true },
)

/** 校验并提交知识库名称与描述。 */
function onSubmit(): void {
  const trimmed = name.value.trim()
  if (trimmed === '' || props.isBusy || (props.initial && !isDirty.value))
    return
  emit(
    'submit',
    trimmed,
    props.initial ? description.value : description.value.trim(),
  )
}
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :title="props.initial ? '编辑知识库' : '新建知识库'"
    :description="
      props.initial
        ? undefined
        : '创建后可上传手册和规程，供关键词检索与语义检索使用。'
    "
    :dirty="isDirty"
    :prevent-close="props.isBusy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <form class="flex flex-col gap-4" @submit.prevent="onSubmit">
      <DtInput
        v-model="name"
        label="知识库名称"
        :maxlength="120"
        required
        placeholder="例如：锅炉运维手册"
      />
      <DtTextarea
        v-model="description"
        label="描述"
        :maxlength="1000"
        hint="选填，可简述资料类型与适用范围。"
        autosize
      />
      <DtNotice v-if="props.error !== ''" intent="danger">
        {{ props.error }}
      </DtNotice>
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
        :disabled="name.trim() === '' || Boolean(props.initial && !isDirty)"
        @click="onSubmit"
      >
        {{ props.initial ? '保存' : '创建' }}
      </DtButton>
    </template>
  </DtModal>
</template>
