<script setup lang="ts">
/** @fileoverview 报告模板配置控件，支持从目录选择模板编码，目录不可用时支持手动输入。 */
import type { DtSelectOption } from '@dt/contracts'
import { readText } from '@dt/modules'
import { DtInput, DtNotice, DtSelect } from '@dt/ui'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { listReportChoices } from '@/api/reports'
import { useRacedFetch } from '@/composables/useRacedFetch'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

// 全部模板占位选项
const ALL_OPTION: DtSelectOption = {
  value: '',
  label: '全部模板（跨模板取最新成功报告）',
}

const raced = useRacedFetch()
const loaded = ref<DtSelectOption[]>([])
const loading = ref(false)
const failed = ref(false)

const current = computed(() => readText(props.value).trim())

const options = computed<DtSelectOption[]>(() => {
  const listed = [ALL_OPTION, ...loaded.value]
  if (
    current.value !== '' &&
    !listed.some((item) => item.value === current.value)
  ) {
    listed.push({
      value: current.value,
      label: `（目录外编码 ${current.value}）`,
    })
  }
  return listed
})

/**
 * 提交选定或输入的报告模板编码。
 * @param raw 模板编码文本
 */
function write(raw: string): void {
  emit('update', raw.trim(), false)
}

/** 加载可选报告模板目录。 */
function load(): void {
  loading.value = true
  failed.value = false
  void raced.run((signal) => listReportChoices(signal), {
    ok: (items) => {
      loaded.value = items.map((item) => ({
        value: item.code,
        label: `${item.name}（${item.code}）${item.is_enabled ? '' : ' [已停用]'}`,
      }))
    },
    fail: () => {
      failed.value = true
    },
    settled: () => {
      loading.value = false
    },
  })
}

onMounted(load)
onBeforeUnmount(() => raced.cancel())
</script>

<template>
  <DtSelect
    v-if="!failed"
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
      报告模板目录加载失败，可手动填写模板编码。
    </DtNotice>
    <DtInput
      :id="controlId"
      :model-value="current"
      size="sm"
      :disabled="disabled"
      :placeholder="field.placeholder ?? '留空表示全部模板'"
      @update:model-value="write"
    />
  </div>
</template>
