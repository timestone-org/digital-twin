<script setup lang="ts">
/** @fileoverview 数据列新增与编辑弹窗，维护公共属性及所选来源配置。 */
import { computed, ref, watch } from 'vue'
import type { DatasetColumn } from '@dt/contracts'
import {
  DATASET_COLUMN_SOURCES,
  DATASET_COLUMN_TYPES,
  ERROR_CODES,
} from '@dt/contracts'
import {
  DtButton,
  DtInput,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'

import * as dataset from '@/api/dataset'
import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'
import { useFormDirty } from '@/composables/useFormDirty'
import ColumnSourceFormula from './ColumnSourceFormula.vue'
import ColumnSourceManual from './ColumnSourceManual.vue'
import ColumnSourcePoint from './ColumnSourcePoint.vue'
import {
  DECIMALS_MAX,
  DECIMALS_MIN,
  emptyColumnForm,
  formStateOf,
  hasNoError,
  KEY_MAX,
  NAME_MAX,
  suggestKey,
  toCreateInput,
  toPatchInput,
  UNIT_MAX,
  validateColumnForm,
  type ColumnFormErrors,
  type ColumnFormSeed,
} from '../scripts/columnForm'
import { SOURCE_OPTIONS, sourceMeta, TYPE_OPTIONS } from '../scripts/columnView'

// 初始空表单校验错误集合
const NO_ERRORS: ColumnFormErrors = {
  key: '',
  name: '',
  nodeKey: '',
  formula: '',
}

const props = defineProps<{
  modelValue: boolean
  tableId: string
  column: DatasetColumn | null
  seed?: ColumnFormSeed
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [message: string]
}>()

const form = ref(emptyColumnForm())
const isFormulaValid = ref(true)
const errors = ref<ColumnFormErrors>({ ...NO_ERRORS })
const isKeyTyped = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)

const { isDirty } = useFormDirty(
  () => form.value,
  () => props.modelValue,
)

const isEdit = computed(() => props.column !== null)
const isBlocked = computed(
  () => form.value.source === 'formula' && !isFormulaValid.value,
)
const sourceHint = computed(() => sourceMeta(form.value.source).hint)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    resetTo(props.column)
  },
  { immediate: true },
)

watch(
  () => form.value.name,
  (next) => {
    errors.value.name = ''
    if (isEdit.value || isKeyTyped.value) return
    form.value.key = suggestKey(next)
  },
)

/**
 * 按目标列与预填值重置表单及校验状态。
 * @param column 待编辑的数据列，新增时为 null
 */
function resetTo(column: DatasetColumn | null): void {
  form.value = formStateOf(column, props.seed)
  errors.value = { ...NO_ERRORS }
  error.value = null
  isFormulaValid.value = true
  isKeyTyped.value = column !== null || (props.seed?.key ?? '') !== ''
}

/**
 * 更新列标识并清除该字段校验错误。
 * @param value 用户输入的列标识
 */
function onKeyInput(value: string): void {
  isKeyTyped.value = true
  errors.value.key = ''
  form.value.key = value
}

/**
 * 切换列取值来源。
 * @param value 选中的来源标识
 */
function onSource(value: string): void {
  const found = DATASET_COLUMN_SOURCES.find((one) => one === value)
  if (found !== undefined) form.value.source = found
}

/**
 * 切换列数据类型。
 * @param value 选中的数据类型标识
 */
function onDataType(value: string): void {
  const found = DATASET_COLUMN_TYPES.find((one) => one === value)
  if (found !== undefined) form.value.dataType = found
}

/**
 * 展示保存失败信息，列标识冲突时定位到对应字段。
 * @param caught 捕获的异常对象
 */
function showFailure(caught: unknown): void {
  if (
    caught instanceof BizError &&
    caught.code === ERROR_CODES.datasetColumnKeyTaken
  ) {
    errors.value.key = '当前台账中已存在该列标识，请使用其他标识。'
    return
  }
  error.value = describeError(caught)
}

/** 提交新增或更新列请求并通知父组件保存结果。 */
async function save(): Promise<void> {
  const target = props.column
  if (target === null) {
    const created = await dataset.createDatasetColumn(
      props.tableId,
      toCreateInput(form.value),
    )
    emit('saved', `列「${created.name}」已新增`)
    return
  }
  await dataset.updateDatasetColumn(
    props.tableId,
    target.id,
    toPatchInput(form.value),
  )
  emit('saved', '列已更新')
}

/** 校验表单并执行保存提交流程。 */
async function onSubmit(): Promise<void> {
  if (busy.value || isBlocked.value) return
  const found = validateColumnForm(form.value, isEdit.value)
  errors.value = found
  if (!hasNoError(found)) return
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
    :title="isEdit ? '编辑列' : '新增列'"
    description="选择数据列的取值来源，支持人工录入、点位历史汇总和公式计算。"
    width="52rem"
    @update:model-value="
      (open) => {
        if (!busy) emit('update:modelValue', open)
      }
    "
  >
    <form class="flex flex-col gap-4" @submit.prevent="onSubmit">
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <DtInput
          v-model="form.name"
          label="列名称"
          required
          :error="errors.name"
          :maxlength="NAME_MAX"
        />
        <DtInput
          :model-value="form.key"
          label="列标识"
          required
          :disabled="isEdit"
          :error="errors.key"
          :maxlength="KEY_MAX"
          :hint="
            isEdit
              ? '列标识用于关联历史记录，创建后不可修改。'
              : '支持中文。公式中使用 {列标识} 引用该列。'
          "
          @update:model-value="onKeyInput"
        />
      </div>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <DtSelect
          :model-value="form.dataType"
          label="数据类型"
          :options="TYPE_OPTIONS"
          @update:model-value="onDataType"
        />
        <DtInput v-model="form.unit" label="单位" :maxlength="UNIT_MAX" />
        <DtNumberInput
          v-model="form.decimals"
          label="小数位"
          :range="{ min: DECIMALS_MIN, max: DECIMALS_MAX, precision: 0 }"
          hint="留空即不限。只影响展示，库里始终存全精度"
        />
      </div>

      <div
        class="flex flex-col gap-3 rounded-md border border-border-subtle p-3"
      >
        <DtSelect
          :model-value="form.source"
          label="取值来源"
          :options="SOURCE_OPTIONS"
          :hint="sourceHint"
          @update:model-value="onSource"
        />

        <ColumnSourceManual
          v-if="form.source === 'manual'"
          v-model:default-value="form.defaultValue"
          v-model:is-required="form.isRequired"
          :data-type="form.dataType"
        />
        <ColumnSourcePoint
          v-else-if="form.source === 'point'"
          v-model:node-key="form.nodeKey"
          v-model:agg="form.agg"
          :node-key-error="errors.nodeKey"
          :column-key="form.key"
        />
        <ColumnSourceFormula
          v-else
          v-model:formula="form.formula"
          :formula-error="errors.formula"
          :table-id="props.tableId"
          :column-key="form.key"
          :unit="form.unit"
          @validity="isFormulaValid = $event"
        />
      </div>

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
      <DtButton :loading="busy" :disabled="isBlocked" @click="onSubmit">
        保存
      </DtButton>
    </template>
  </DtModal>
</template>
