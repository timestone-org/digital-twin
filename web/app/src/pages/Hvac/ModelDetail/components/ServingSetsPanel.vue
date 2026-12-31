<script setup lang="ts">
/** @fileoverview 管理本模型参与正式推荐的组合。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { AcModel } from '@dt/contracts'
import { DtButton, DtNotice } from '@dt/ui'
import { saveServingSets } from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import PlanCombination from '@/features/hvac/PlanCombination.vue'
import { formatSet } from '@/features/hvac/modelView'

const props = defineProps<{ model: AcModel }>()
const emit = defineEmits<{
  saved: [model: AcModel]
  editing: [value: boolean]
  dirty: [value: boolean]
}>()
const groups = ref<string[][]>([])
const editing = ref(false)
const saving = ref(false)
const error = ref('')
const changed = computed(
  () =>
    JSON.stringify(groups.value) !== JSON.stringify(props.model.serving_sets),
)

watch(
  () => editing.value && changed.value,
  (value) => emit('dirty', value),
  { immediate: true },
)
onBeforeUnmount(() => emit('dirty', false))

/** 进入服务组合编辑模式。 */
function start(): void {
  groups.value = props.model.serving_sets.map((group) => [...group])
  error.value = ''
  editing.value = true
  emit('editing', true)
}

/** 退出服务组合编辑模式。 */
function close(): void {
  editing.value = false
  emit('editing', false)
}

/**
 * 向待保存列表添加不重复的服务组合。
 * @param group 待添加的机组组合
 */
function add(group: string[]): void {
  if (!groups.value.some((item) => formatSet(item) === formatSet(group)))
    groups.value.push(group)
}

/** 保存更新后的服务组合列表。 */
async function save(): Promise<void> {
  if (saving.value || !changed.value || !groups.value.length) return
  saving.value = true
  error.value = ''
  try {
    const saved = await saveServingSets(props.model.id, groups.value)
    close()
    emit('saved', saved)
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <DtButton
    v-if="!editing"
    class="self-start"
    size="sm"
    variant="outline"
    @click="start"
    >编辑服务组合</DtButton
  >
  <div
    v-else
    class="flex flex-col gap-3 rounded-md border border-border-subtle p-3"
  >
    <p class="m-0 text-sm">
      保存后，实时推荐和已启用的自动下发将比较这些组合。新增组合的分钟数点位可在「点位绑定」配置。
    </p>
    <fieldset
      :disabled="saving"
      class="m-0 flex flex-col items-start gap-3 border-0 p-0"
    >
      <div class="flex flex-wrap gap-2">
        <DtButton
          v-for="group in groups"
          :key="formatSet(group)"
          variant="outline"
          size="sm"
          :aria-label="'移除 ' + formatSet(group)"
          @click="groups = groups.filter((item) => item !== group)"
        >
          {{ formatSet(group) }} ×
        </DtButton>
      </div>
      <PlanCombination :room-id="model.room.id" @add="add" />
    </fieldset>
    <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    <div class="flex flex-wrap items-center justify-end gap-2">
      <DtButton
        size="sm"
        variant="ghost"
        intent="neutral"
        :disabled="saving"
        @click="close"
        >取消</DtButton
      >
      <DtButton
        size="sm"
        :disabled="!changed || !groups.length"
        :loading="saving"
        @click="save"
        >保存服务组合</DtButton
      >
    </div>
  </div>
</template>
