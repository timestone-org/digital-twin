<script setup lang="ts">
/**
 * @fileoverview 新建或编辑台账的表单弹窗组件。
 */
import { computed, ref, watch } from 'vue'
import type {
  DatasetCollectMode,
  DatasetTableSummary,
  DtSelectOption,
} from '@dt/contracts'
import { DATASET_COLLECT_MODES, ERROR_CODES } from '@dt/contracts'
import {
  DtHelpTip,
  DtButton,
  DtInput,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSwitch,
  DtTextarea,
} from '@dt/ui'

import * as dataset from '@/api/dataset'
import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'
import { useFormDirty } from '@/composables/useFormDirty'
import {
  DEFAULT_INTERVAL_S,
  DESCRIPTION_MAX,
  formStateOf,
  INTERVAL_S_MAX,
  INTERVAL_S_MIN,
  NAME_MAX,
  RETENTION_DAYS_MAX,
  suggestCode,
  toCreateInput,
  toPatchInput,
  validateTableForm,
  type TableFormState,
} from '../scripts/tableForm'

// 取数方式下拉选项
const COLLECT_MODES: readonly DtSelectOption[] = [
  { value: 'manual', label: '人工录入' },
  { value: 'aggregate', label: '自动采集（从点位历史汇总）' },
]

const props = defineProps<{
  modelValue: boolean
  table: DatasetTableSummary | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [message: string, createdId: string | null]
}>()

const code = ref('')
const name = ref('')
const description = ref('')
const collectMode = ref<DatasetCollectMode>('manual')
const intervalSeconds = ref<number | undefined>(DEFAULT_INTERVAL_S)
const retentionDays = ref<number | undefined>(undefined)
const isEnabled = ref(true)
const codeError = ref('')
const nameError = ref('')
const isCodeTyped = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)

const { isDirty } = useFormDirty(
  [
    code,
    name,
    description,
    collectMode,
    intervalSeconds,
    retentionDays,
    isEnabled,
  ],
  () => props.modelValue,
)

const isEdit = computed(() => props.table !== null)
const state = computed<TableFormState>(() => ({
  code: code.value,
  name: name.value,
  description: description.value,
  collectMode: collectMode.value,
  intervalSeconds: intervalSeconds.value,
  retentionDays: retentionDays.value,
  isEnabled: isEnabled.value,
}))

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    resetTo(props.table)
  },
  { immediate: true },
)

watch(name, (next) => {
  nameError.value = ''
  if (isEdit.value || isCodeTyped.value) return
  code.value = suggestCode(next)
})

/**
 * 按目标台账重置表单状态。
 * @param table 待编辑的台账，为 null 时重置为新建默认值
 */
function resetTo(table: DatasetTableSummary | null): void {
  const next = formStateOf(table)
  error.value = null
  codeError.value = ''
  nameError.value = ''
  isCodeTyped.value = table !== null
  code.value = next.code
  name.value = next.name
  description.value = next.description
  collectMode.value = next.collectMode
  intervalSeconds.value = next.intervalSeconds
  retentionDays.value = next.retentionDays
  isEnabled.value = next.isEnabled
}

/**
 * 更新取数方式选择值。
 * @param value 下拉框选中的取数方式值
 */
function onCollectMode(value: string): void {
  const found = DATASET_COLLECT_MODES.find((mode) => mode === value)
  if (found !== undefined) collectMode.value = found
}

/**
 * 更新台账编码输入值。
 * @param value 用户输入的编码文本
 */
function onCodeInput(value: string): void {
  isCodeTyped.value = true
  codeError.value = ''
  code.value = value
}

/**
 * 展示提交失败对应的字段错误或全局提示。
 * @param caught 捕获的异常对象
 */
function showFailure(caught: unknown): void {
  if (
    caught instanceof BizError &&
    caught.code === ERROR_CODES.datasetTableCodeTaken
  ) {
    codeError.value = '台账编码已被占用，请使用其他编码。'
    return
  }
  error.value = describeError(caught)
}

/** 提交新建或编辑台账请求并通知保存结果。 */
async function save(): Promise<void> {
  const target = props.table
  if (target === null) {
    const created = await dataset.createDatasetTable(toCreateInput(state.value))
    emit('saved', `台账「${created.name}」已创建`, created.id)
    return
  }
  await dataset.updateDatasetTable(target.id, toPatchInput(state.value, target))
  emit('saved', '台账已更新', null)
}

/** 校验并提交台账表单。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
  const found = validateTableForm(state.value, isEdit.value)
  codeError.value = found.code
  nameError.value = found.name
  if (found.code !== '' || found.name !== '') return
  busy.value = true
  error.value = null
  try {
    await save()
    emit('update:modelValue', false)
  } catch (caught) {
    showFailure(caught)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :dirty="isDirty"
    :close-on-backdrop="!busy"
    :title="isEdit ? '编辑台账' : '新建台账'"
    description="创建台账后，可在列配置中定义数据来源和计算规则。"
    width="46rem"
    @update:model-value="
      (open) => {
        if (!busy) emit('update:modelValue', open)
      }
    "
  >
    <form class="dt-form-grid" @submit.prevent="onSubmit">
      <DtInput
        v-model="name"
        label="台账名称"
        required
        :error="nameError"
        :maxlength="NAME_MAX"
      />
      <DtInput
        :model-value="code"
        label="台账编码"
        help="大屏通过 ds:台账编码:列标识 引用台账中的数据列。创建后无法修改编码。"
        required
        :disabled="isEdit"
        :error="codeError"
        :hint="isEdit ? '创建后不可修改。' : '请输入全局唯一的英文标识。'"
        @update:model-value="onCodeInput"
      />
      <DtTextarea
        v-model="description"
        class="dt-form-grid__wide"
        label="说明"
        :maxlength="DESCRIPTION_MAX"
        hint="请说明记录内容、填报人员和更新频率。"
      />
      <DtSelect
        :model-value="collectMode"
        label="取数方式"
        :options="COLLECT_MODES"
        @update:model-value="onCollectMode"
      >
        <template #label-extra
          ><DtHelpTip
            label="取数方式说明"
            text="人工录入时由用户填写记录。自动采集时，系统按台账周期汇总点位历史数据。"
        /></template>
      </DtSelect>
      <DtNumberInput
        v-if="collectMode === 'aggregate'"
        v-model="intervalSeconds"
        label="台账周期"
        unit="秒"
        :range="{ min: INTERVAL_S_MIN, max: INTERVAL_S_MAX, precision: 0 }"
        hint="取值范围为 1 秒至 1 天。"
      >
        <template #label-extra
          ><DtHelpTip
            label="台账周期说明"
            text="每条汇总记录对应的时间长度。例如设置为 3600 秒时，按小时汇总。"
        /></template>
      </DtNumberInput>
      <DtNumberInput
        v-model="retentionDays"
        label="保留期"
        unit="天"
        :range="{ min: 1, max: RETENTION_DAYS_MAX, precision: 0 }"
        hint="留空即永久保留"
      />
      <DtSwitch v-model="isEnabled" label="启用" />
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    </form>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="
          () => {
            if (!busy) emit('update:modelValue', false)
          }
        "
      >
        取消
      </DtButton>
      <DtButton :loading="busy" @click="onSubmit">保存</DtButton>
    </template>
  </DtModal>
</template>
