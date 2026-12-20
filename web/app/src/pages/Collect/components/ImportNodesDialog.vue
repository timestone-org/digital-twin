<script setup lang="ts">
/** @fileoverview 批量导入选中节点为采集点位的确认弹窗，支持逐行编辑编码与设置默认参数。 */
import { computed, ref, watch } from 'vue'
import type {
  CollectDataType,
  CollectPointItemInput,
  DtNumberRange,
  DtSelectOption,
} from '@dt/contracts'
import { COLLECT_MIN_INTERVAL_MS } from '@dt/contracts'
import {
  DtButton,
  DtField,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtPagination,
  DtSelect,
  DtSwitch,
} from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'
import type { ImportDraft } from '../scripts/importDrafts'
import { codeProblems, toPointItems } from '../scripts/importDrafts'
import ImportDraftRow from './ImportDraftRow.vue'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    drafts: readonly ImportDraft[]
    /** 已占用点位编码集合。 */
    takenCodes: ReadonlySet<string>
    loading?: boolean | undefined
  }>(),
  { loading: false },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  confirm: [items: CollectPointItemInput[]]
}>()

// 数据类型选项
const DATA_TYPES: readonly DtSelectOption[] = [
  { value: 'float', label: '浮点数' },
  { value: 'int', label: '整数' },
  { value: 'bool', label: '布尔' },
  { value: 'string', label: '字符串' },
]
// 采样周期输入范围
const SAMPLING_RANGE: DtNumberRange = {
  min: COLLECT_MIN_INTERVAL_MS,
  step: 100,
}
const DEADBAND_RANGE: DtNumberRange = { min: 0, step: 0.1, precision: 3 } // 归档死区输入范围
const RETENTION_RANGE: DtNumberRange = { min: 0, step: 1 } // 保留期输入范围（0 表示全局策略）

const isBusy = computed(() => props.loading === true)

const rows = ref<ImportDraft[]>([])
const DRAFT_PAGE_SIZE = 50 // 每页草稿行数
const page = ref(1)
const pageOffset = computed(() => (page.value - 1) * DRAFT_PAGE_SIZE)
const visibleRows = computed(() =>
  rows.value.slice(pageOffset.value, pageOffset.value + DRAFT_PAGE_SIZE),
)
const fallbackType = ref<CollectDataType>('float')
const samplingIntervalMs = ref(1000)
const archiveEnabled = ref(true)
const deadband = ref(0)
const retentionDays = ref(0)

const { isDirty } = useFormDirty(
  [samplingIntervalMs, archiveEnabled, deadband, retentionDays, rows],
  () => props.modelValue,
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    rows.value = props.drafts.map((draft) => ({ ...draft }))
    page.value = 1
    fallbackType.value = 'float'
    samplingIntervalMs.value = 1000
    archiveEnabled.value = true
    deadband.value = 0
    retentionDays.value = 0
  },
  { immediate: true },
)

watch(
  () => props.drafts,
  (drafts) => {
    if (!props.modelValue) return
    rows.value = drafts.map((draft) => ({ ...draft }))
    page.value = 1
  },
)

const count = computed(() => rows.value.length)
const problems = computed(() => codeProblems(rows.value, props.takenCodes))
const typeless = computed(
  () => rows.value.filter((row) => row.fieldType === null).length,
)

/**
 * 更新当前页指定行的点位编码。
 * @param index 当前页内行索引
 * @param code 新点位编码
 */
function setCode(index: number, code: string): void {
  const row = rows.value[pageOffset.value + index]
  if (row !== undefined) row.code = code
}

/** 跳转至首个存在编码问题的草稿页。 */
function showFirstProblem(): void {
  const index = rows.value.findIndex((row) => problems.value.has(row.address))
  if (index >= 0) page.value = Math.floor(index / DRAFT_PAGE_SIZE) + 1
}

/** 校验通过后提交本批导入点位数据。 */
function confirm(): void {
  if (isBusy.value || count.value === 0 || problems.value.size > 0) return
  emit(
    'confirm',
    toPointItems(rows.value, {
      fallbackType: fallbackType.value,
      samplingIntervalMs: samplingIntervalMs.value,
      archiveEnabled: archiveEnabled.value,
      deadband: deadband.value,
      retentionDays: retentionDays.value,
    }),
  )
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :dirty="isDirty"
    title="导入选中节点"
    width="48rem"
    :close-on-backdrop="!isBusy"
    @update:model-value="
      ($event || !isBusy) && emit('update:modelValue', $event)
    "
  >
    <div class="flex flex-col gap-3">
      <DtNotice v-if="problems.size > 0" intent="warning" icon="alert-triangle">
        有 {{ problems.size }} 行点位编码需要修正。编码支持 #、=、;
        等英文符号，最多 64
        个字符，不能含空白、控制字符或冒号；中文名称已自动转换为拼音编码，可手动修改。
      </DtNotice>
      <DtButton
        v-if="problems.size > 0"
        variant="ghost"
        @click="showFirstProblem"
      >
        定位首个编码问题
      </DtButton>

      <p class="m-0 text-sm text-text-secondary">
        将导入
        <span class="text-accent-on-surface">{{ count }}</span>
        个节点为采集点位。
      </p>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <DtField label="采样周期（毫秒）" hint="统一应用到所有导入节点。">
          <DtNumberInput v-model="samplingIntervalMs" :range="SAMPLING_RANGE" />
        </DtField>
        <DtField
          label="默认数据类型"
          :hint="`仅适用于未识别数据类型的 ${typeless} 个节点。`"
        >
          <DtSelect v-model="fallbackType" :options="DATA_TYPES" />
        </DtField>
      </div>

      <label
        class="flex items-center justify-between rounded-md border border-border-subtle bg-surface-sunken/40 px-3 py-2.5"
      >
        <span class="text-sm text-text-secondary">导入时启用历史归档</span>
        <DtSwitch v-model="archiveEnabled" aria-label="导入时启用历史归档" />
      </label>
      <div v-if="archiveEnabled" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <DtField
          label="归档死区"
          help="数值与上次归档值的差值绝对值超过死区时，系统记录新值。质量变化或心跳到期也会触发归档。"
          hint="设为 0 时，数值变化即归档。"
        >
          <DtNumberInput v-model="deadband" :range="DEADBAND_RANGE" />
        </DtField>
        <DtField label="保留期（天）" hint="设为 0 时使用全局保留策略。">
          <DtNumberInput v-model="retentionDays" :range="RETENTION_RANGE" />
        </DtField>
      </div>

      <div
        class="max-h-72 overflow-y-auto rounded-md border border-border-subtle"
      >
        <ImportDraftRow
          v-for="(row, index) in visibleRows"
          :key="row.address"
          :draft="row"
          :fallback-type="fallbackType"
          :problem="problems.get(row.address)"
          :disabled="isBusy"
          @update:code="setCode(index, $event)"
        />
      </div>
      <DtPagination
        v-if="count > DRAFT_PAGE_SIZE"
        v-model:page="page"
        :size="DRAFT_PAGE_SIZE"
        :total="count"
        :size-options="[DRAFT_PAGE_SIZE]"
        aria-label="节点草稿分页"
      />
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="isBusy"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton
        icon="download"
        :loading="isBusy"
        :disabled="count === 0 || problems.size > 0"
        @click="confirm"
      >
        导入 {{ count }} 个节点
      </DtButton>
    </template>
  </DtModal>
</template>
