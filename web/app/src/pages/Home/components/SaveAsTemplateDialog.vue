<script setup lang="ts">
/** @fileoverview 将指定大屏另存为模板的弹窗，采集名称、分类与描述。 */

import { computed, ref, watch } from 'vue'
import { DtButton, DtInput, DtModal, DtNotice, DtTextarea } from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'

import type { DashboardSummary } from '@/api/dashboardWire'

const props = withDefaults(
  defineProps<{
    open: boolean
    dashboard: DashboardSummary | null
    loading?: boolean
  }>(),
  { loading: false },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
  submit: [payload: { name: string; category: string; description: string }]
}>()

const name = ref('')
const category = ref('')
const description = ref('')

const { isDirty } = useFormDirty(
  [name, category, description],
  () => props.open,
)

const canSubmit = computed(() => name.value.trim().length > 0 && !props.loading)

watch(
  () => [props.open, props.dashboard?.id] as const,
  ([open]) => {
    const source = props.dashboard
    if (!open || source === null) return
    name.value = `${source.name} 模板`
    category.value = ''
    description.value = source.description ?? ''
  },
  { immediate: true },
)

/** 提交另存为模板的表单数据。 */
function submit(): void {
  if (!canSubmit.value) return
  emit('submit', {
    name: name.value.trim(),
    category: category.value.trim(),
    description: description.value.trim(),
  })
}
</script>

<template>
  <DtModal
    :model-value="open"
    :dirty="isDirty"
    title="另存为模板"
    :description="dashboard === null ? undefined : `源屏：${dashboard.name}`"
    width="34rem"
    :close-on-backdrop="!loading"
    @update:model-value="
      (nextOpen) => {
        if (!loading) emit('update:open', nextOpen)
      }
    "
  >
    <div class="flex flex-col gap-4">
      <DtNotice icon="layers">
        模板保留另存时的大屏配置。后续对原大屏的修改不会同步到模板。
      </DtNotice>
      <DtInput v-model="name" label="模板名称" required @enter="submit" />
      <DtInput
        v-model="category"
        label="分类"
        placeholder="如：能源 / 楼宇 / 产线"
      />
      <DtTextarea
        v-model="description"
        label="描述"
        rows="3"
        placeholder="请输入模板的适用场景"
      />
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="loading"
        @click="
          () => {
            if (!loading) emit('update:open', false)
          }
        "
      >
        取消
      </DtButton>
      <DtButton
        icon="save"
        :loading="loading ?? false"
        :disabled="!canSubmit"
        @click="submit"
      >
        保存模板
      </DtButton>
    </template>
  </DtModal>
</template>
