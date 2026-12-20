<script setup lang="ts">
/** @fileoverview 新建或编辑公式的表单弹窗，负责标识、名称、分类、形参表与公式体维护。 */
import FormulaDisplay from '@/features/dataset-formula/FormulaDisplay.vue'
import { computed, ref, watch } from 'vue'
import type { DatasetFormulaDef, FieldError } from '@dt/contracts'
import { ERROR_CODES, PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtTextarea,
} from '@dt/ui'

import * as formulas from '@/api/datasetFormulas'
import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'
import { useFormDirty } from '@/composables/useFormDirty'
import FormulaCrossTable from '@/features/dataset-formula/FormulaCrossTable.vue'
import { columnRef, type InsertPayload } from '@/features/dataset-formula/text'
import { useTextInsertion } from '@/features/dataset-formula/useTextInsertion'
import { useAuthStore } from '@/stores/auth'

import FormulaParamRows from './FormulaParamRows.vue'
import {
  CODE_MAX,
  DESCRIPTION_MAX,
  EXPRESSION_MAX,
  NAME_MAX,
  blankParam,
  formStateOf,
  hasError,
  isSemanticChange,
  toCreateInput,
  toPatchInput,
  validateFormulaForm,
  type FormulaFormErrors,
  type FormulaFormState,
  type ParamDraft,
} from '../scripts/formulaForm'
import { categoryOptions, savedMessage } from '../scripts/formulaView'

// 编辑公式时的影响提示文案
const EDIT_WARNING =
  '公式变更将立即对所有引用该公式的台账列生效。历史数据需在各台账中重新计算，请先核对引用范围。'

// 空白表单错误对象
const NO_ERRORS: FormulaFormErrors = {
  code: '',
  name: '',
  expression: '',
  params: '',
}

const props = defineProps<{
  modelValue: boolean
  formula: DatasetFormulaDef | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [message: string]
}>()

let rowSeed = 0
/** 生成会话内唯一的新增形参行标识。 */
const nextRowId = (): string => `p${(rowSeed += 1)}`

const code = ref('')
const name = ref('')
const category = ref('')
const expression = ref('')
const area = ref<{ textareaEl?: HTMLTextAreaElement | null } | null>(null)
const text = useTextInsertion(() => area.value?.textareaEl ?? null)
const description = ref('')
const params = ref<ParamDraft[]>([])
const errors = ref<FormulaFormErrors>(NO_ERRORS)
const rejected = ref('')
const failure = ref<string | null>(null)
const incompatible = ref<readonly FieldError[]>([])
const busy = ref(false)
const auth = useAuthStore()
const canReadTables = computed(() => auth.can([PERMISSION_CODES.datasetView]))
const namedParams = computed(() => params.value.filter((p) => p.name.trim()))

const { isDirty } = useFormDirty(
  [code, name, category, expression, description, params],
  () => props.modelValue,
)

const isEdit = computed(() => props.formula !== null)
const state = computed<FormulaFormState>(() => ({
  code: code.value,
  name: name.value,
  category: category.value,
  expression: expression.value,
  description: description.value,
  params: params.value,
}))
const categoryList = computed(() => categoryOptions(category.value))
const hasValueParam = computed(() =>
  params.value.some((param) => param.kind === 'value'),
)

watch(
  () => props.modelValue,
  (open) => {
    if (open) resetTo(props.formula)
  },
  { immediate: true },
)

/**
 * 按指定公式重置表单草稿与错误提示。
 * @param formula 待编辑的公式定义，新建时为 null
 */
function resetTo(formula: DatasetFormulaDef | null): void {
  const next = formStateOf(formula, nextRowId)
  errors.value = NO_ERRORS
  rejected.value = ''
  failure.value = null
  incompatible.value = []
  code.value = next.code
  name.value = next.name
  category.value = next.category
  expression.value = next.expression
  text.moveToEnd(next.expression.length)
  description.value = next.description
  params.value = next.params
}

/**
 * 向公式体插入引用片段。
 * @param payload 待插入文本及光标位置信息
 */
function insertReference(payload: InsertPayload): void {
  if (busy.value) return
  void text.insert(expression.value, payload, (next) => {
    expression.value = next
  })
}

/**
 * 向公式体插入形参引用。
 * @param name 形参名称
 */
function insertParam(name: string): void {
  const snippet = columnRef(name.trim())
  insertReference({ snippet, caret: snippet.length })
}

/**
 * 根据保存失败原因更新对应字段或表单级错误提示。
 * @param caught 保存请求抛出的异常
 */
function showFailure(caught: unknown): void {
  if (caught instanceof BizError) {
    if (caught.code === ERROR_CODES.datasetFormulaCodeTaken) {
      errors.value = {
        ...errors.value,
        code: '该公式标识已被占用，请使用其他标识。',
      }
      return
    }
    if (
      caught.code === ERROR_CODES.datasetFormulaInUse &&
      caught.details.length
    ) {
      incompatible.value = caught.details
      failure.value = '请先修改以下引用，再保存公式。'
      return
    }
    if (caught.code === ERROR_CODES.datasetFormulaInvalid) {
      rejected.value = caught.message
      return
    }
  }
  failure.value = describeError(caught)
}

/** 执行公式新建或更新请求并通知保存结果。 */
async function save(): Promise<void> {
  const target = props.formula
  if (target === null) {
    const created = await formulas.createDatasetFormula(
      toCreateInput(state.value),
    )
    emit(
      'saved',
      `已创建公式「${created.name}」，可在台账列中使用 @${created.code}(…) 调用。`,
    )
    return
  }
  const updated = await formulas.updateDatasetFormula(
    target.id,
    toPatchInput(state.value),
  )
  emit(
    'saved',
    savedMessage(updated.usages, isSemanticChange(target, state.value)),
  )
}

/** 校验表单并提交公式保存操作。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
  const found = validateFormulaForm(state.value, isEdit.value)
  errors.value = found
  if (hasError(found)) return
  busy.value = true
  rejected.value = ''
  failure.value = null
  incompatible.value = []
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
    :title="isEdit ? `编辑公式 ${props.formula?.code}` : '新建公式'"
    description="在台账列中使用 @标识(实参) 调用公式。"
    width="46rem"
    @update:model-value="
      (open) => {
        if (!busy) emit('update:modelValue', open)
      }
    "
  >
    <form class="flex flex-col gap-4" @submit.prevent="onSubmit">
      <DtNotice v-if="isEdit" intent="warning" icon="alert-triangle">
        {{ EDIT_WARNING }}
      </DtNotice>

      <div class="grid grid-cols-2 gap-3">
        <DtInput
          v-model="name"
          label="名称"
          required
          :error="errors.name"
          :maxlength="NAME_MAX"
        />
        <DtInput
          v-model="code"
          label="调用标识"
          help="台账公式通过此标识调用公式库中的条目。例如标识为“单位能耗”时，可写作 @单位能耗({能耗}, {产量})。"
          required
          :disabled="isEdit"
          :error="errors.code"
          :maxlength="CODE_MAX"
          :hint="isEdit ? '创建后不可修改。' : '全局唯一，支持中文。'"
        />
        <DtSelect
          :model-value="category"
          label="分类"
          :options="categoryList"
          hint="列表按分类分组"
          @update:model-value="category = $event"
        />
      </div>

      <FormulaParamRows
        :params="params"
        :error="errors.params"
        :disabled="busy"
        @update="params = $event"
        @add="params = [...params, blankParam(nextRowId())]"
      />

      <DtTextarea
        ref="area"
        v-model="expression"
        label="公式体"
        mono
        required
        :rows="3"
        :error="errors.expression || rejected"
        :maxlength="EXPRESSION_MAX"
        hint="形参写作 {形参名}，跨表取值写作 {台账编码.列标识}。"
        @input="text.sync"
        @click="text.sync"
        @keyup="text.sync"
        @select="text.sync"
      />
      <div v-if="expression.trim()" class="min-w-0">
        <p class="mb-1 text-xs text-text-secondary">排版预览</p>
        <FormulaDisplay :source="expression" preview />
      </div>
      <div
        v-if="namedParams.length"
        class="flex flex-wrap items-center gap-2"
        role="group"
        aria-label="插入形参"
      >
        <span class="text-caption text-text-secondary">插入形参</span>
        <DtButton
          v-for="param in namedParams"
          :key="param.rowId"
          variant="outline"
          size="sm"
          :disabled="busy"
          @click="insertParam(param.name)"
          >{{ columnRef(param.name.trim()) }}</DtButton
        >
      </div>
      <FormulaCrossTable
        v-if="props.modelValue && canReadTables"
        @insert="insertReference"
      />

      <DtNotice v-if="rejected && hasValueParam" intent="info">
        如果校验提示时间窗口或期数必须使用字面量，请检查相应取值参数的默认值。
        系统需要将默认值代入示例调用，才能校验公式。
      </DtNotice>

      <DtTextarea
        v-model="description"
        label="说明"
        :maxlength="DESCRIPTION_MAX"
        hint="请说明计算用途和口径依据。"
      />

      <DtNotice v-if="failure" intent="danger">
        {{ failure }}
        <ul v-if="incompatible.length" class="list-disc pl-5">
          <li v-for="item in incompatible" :key="item.field">
            {{ item.message }}
          </li>
        </ul>
      </DtNotice>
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
