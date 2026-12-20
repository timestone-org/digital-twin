<script setup lang="ts">
/** @fileoverview 大屏引用配置控件，支持选择当前项目大屏或手动输入大屏 ID。 */
import type { DtSelectOption } from '@dt/contracts'
import { readText } from '@dt/modules'
import { DtInput, DtNotice, DtSelect } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { useRacedFetch } from '@/composables/useRacedFetch'
import { useEditorProjectId } from '../editorContext'
import { loadProjectDashboards } from './dashboardOptions'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const NONE_OPTION: DtSelectOption = { value: '', label: '（未选择）' } // 未选择占位选项

const projectId = useEditorProjectId()
const raced = useRacedFetch()

const loaded = ref<DtSelectOption[]>([])
const loading = ref(false)
const failed = ref(false)

const current = computed(() => readText(props.value))
const hasProject = computed(() => (projectId?.value ?? '') !== '')
const canPick = computed(() => hasProject.value && !failed.value)

const options = computed<DtSelectOption[]>(() => {
  const listed = [NONE_OPTION, ...loaded.value]
  if (current.value !== '' && !listed.some((o) => o.value === current.value)) {
    listed.push({ value: current.value, label: `（列表外 ${current.value}）` })
  }
  return listed
})

/**
 * 提交选定或输入的目标大屏 ID。
 * @param raw 大屏 ID 文本
 */
function write(raw: string): void {
  emit('update', raw === '' ? undefined : raw, false)
}

watch(
  () => projectId?.value ?? '',
  (id) => {
    loaded.value = []
    failed.value = false
    if (id === '') return
    loading.value = true
    void raced.run(() => loadProjectDashboards(id), {
      ok: (list) => {
        loaded.value = list.map((item) => ({
          value: item.id,
          label: item.name,
        }))
      },
      fail: () => {
        failed.value = true
      },
      settled: () => {
        loading.value = false
      },
    })
  },
  { immediate: true },
)
</script>

<template>
  <DtSelect
    v-if="canPick"
    :control-id="controlId"
    :model-value="current"
    :options="options"
    size="sm"
    :disabled="disabled === true || loading"
    :aria-label="field.label"
    @update:model-value="write"
  />
  <div v-else class="flex flex-col gap-1">
    <DtNotice intent="warning" icon="alert-triangle">
      大屏列表加载失败，请手动输入大屏 ID。
    </DtNotice>
    <DtInput
      :id="controlId"
      :model-value="current"
      size="sm"
      :disabled="disabled"
      :placeholder="field.placeholder ?? '目标大屏 id'"
      @update:model-value="write"
    />
  </div>
</template>
