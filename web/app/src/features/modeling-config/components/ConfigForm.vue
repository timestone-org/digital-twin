<script setup lang="ts">
/** @fileoverview 由算子配置定义生成参数表单，支持字段帮助、校验和恢复默认值。 */
import type { DtSelectOption } from '@dt/contracts'
import {
  DtHelpTip,
  DtField,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import type { FieldWidget, FormField, FormOptions } from '../scripts/schemaForm'
import { isDefault, visibleFields } from '../scripts/schemaForm'
import { configError, fieldValue, numberRange } from '../scripts/configValues'
import type { ConfigStatus } from '../scripts/configValues'
import { hiddenInvalidField } from '../scripts/switchGuard'

import ArrayConfigInput from './ArrayConfigInput.vue'
import ColumnPicker from './ColumnPicker.vue'
import ColumnAggregations from './ColumnAggregations.vue'
import MomentInput from './MomentInput.vue'
import StructuredConfigInput from './StructuredConfigInput.vue'
import ConfigResetButton from './ConfigResetButton.vue'

// 行内显示恢复默认按钮的控件类型
const INLINE_RESET_WIDGETS: readonly FieldWidget[] = [
  'text',
  'number',
  'integer',
  'switch',
  'select',
  'column',
  'table',
]

const props = defineProps<{
  fields: readonly FormField[]
  config: Record<string, unknown>
  options: FormOptions
  isReadonly: boolean
}>()

const emit = defineEmits<{
  change: [key: string, value: unknown]
  /** 请求重新加载台账列表。 */
  reloadTables: []
  status: [value: ConfigStatus]
}>()

const drafts = ref<Record<string, ConfigStatus>>({})
const switchError = ref('')
watch(
  () => props.config,
  () => {
    switchError.value = ''
  },
)
const shownFields = computed(() => visibleFields(props.fields, props.config))
const status = computed<ConfigStatus>(() => {
  if (props.isReadonly) return { message: '', hasDraft: false }
  const issues = shownFields.value.map((field) => ({
    field,
    draft: drafts.value[field.key],
    message:
      drafts.value[field.key]?.message ||
      configError(field, fieldValue(field, props.config)),
  }))
  const first =
    issues.find((issue) => issue.draft?.hasDraft === true) ??
    issues.find((issue) => issue.message !== '')
  return {
    message:
      switchError.value ||
      (first ? `${first.field.label}：${first.message}` : ''),
    hasDraft: issues.some((issue) => issue.draft?.hasDraft === true),
  }
})
watch(status, (value) => emit('status', value), { immediate: true })

/**
 * 变更指定配置项的值；会隐藏错误或未应用草稿时阻止切换并提示。
 * @param key 字段键名
 * @param value 新配置值
 */
function changeValue(key: string, value: unknown): void {
  if (props.isReadonly) return
  const blocked = hiddenInvalidField(props.fields, props.config, drafts.value, {
    key,
    value,
  })
  if (blocked) {
    switchError.value = `请先修正或应用「${blocked.label}」再切换选项`
    return
  }
  switchError.value = ''
  emit('change', key, value)
}

/**
 * 变更数值型配置项，可空字段清空时写为 null。
 * @param field 字段定义
 * @param value 输入数值
 */
function changeNumber(field: FormField, value: number | undefined): void {
  changeValue(field.key, value === undefined && field.isNullable ? null : value)
}

/**
 * 记录子编辑器的草稿与校验状态。
 * @param key 字段键名
 * @param value 编辑状态
 */
function setDraft(key: string, value: ConfigStatus): void {
  drafts.value = { ...drafts.value, [key]: value }
}

// 台账下拉框的搜索与占位配置
const TABLE_DISPLAY = {
  searchable: true,
  placeholder: '请选择台账',
  searchPlaceholder: '按名称或编码搜索',
}

// 列选择下拉框的搜索与占位配置
const COLUMN_DISPLAY = {
  searchable: true,
  placeholder: '请选择列',
  searchPlaceholder: '按列名搜索',
}

/**
 * 读取字段的字符串值，非字符串时返回空串。
 * @param field 字段定义
 */
function textOf(field: FormField): string {
  const value = fieldValue(field, props.config)
  return typeof value === 'string' ? value : ''
}

/**
 * 读取字段的数值，非数值时返回 undefined。
 * @param field 字段定义
 */
function numberOf(field: FormField): number | undefined {
  const value = fieldValue(field, props.config)
  return typeof value === 'number' ? value : undefined
}

/**
 * 读取字段的布尔值。
 * @param field 字段定义
 */
function boolOf(field: FormField): boolean {
  return fieldValue(field, props.config) === true
}

/**
 * 读取字段的字符串列表值。
 * @param field 字段定义
 */
function listOf(field: FormField): readonly string[] {
  const value = fieldValue(field, props.config)
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

/**
 * 构造台账下拉选项，并保留当前配置中不在列表内的编码。
 * @param field 字段定义
 */
function tableOptions(field: FormField): readonly DtSelectOption[] {
  const listed = props.options.tables.map((item) => ({
    value: item.code,
    label: `${item.name}（${item.code}）`,
  }))
  const current = textOf(field)
  if (current === '' || listed.some((item) => item.value === current)) {
    return listed
  }
  return [{ value: current, label: missingLabel(current) }, ...listed]
}

/**
 * 返回未出现在台账列表中的编码显示文本。
 * @param code 台账编码
 */
function missingLabel(code: string): string {
  return props.options.tablesState === 'loading'
    ? code
    : `${code}（未在台账列表中找到）`
}

/**
 * 构造单值列下拉选项，并保留当前配置中不在候选内的列名。
 * @param field 字段定义
 */
function columnOptions(field: FormField): readonly DtSelectOption[] {
  const listed = props.options.columns.map((item) => ({
    value: item.key,
    label: item.name || item.key,
  }))
  const current = textOf(field)
  if (current === '' || listed.some((item) => item.value === current)) {
    return listed
  }
  return [{ value: current, label: `${current}（上游未提供此列）` }, ...listed]
}

/**
 * 判断字段当前是否允许恢复为默认值。
 * @param field 字段定义
 */
function canReset(field: FormField): boolean {
  if (props.isReadonly || field.fallback === undefined) return false
  return !isDefault(field, props.config[field.key])
}

/**
 * 计算字段当前配置值的校验错误信息。
 * @param field 字段定义
 */
function errorOf(field: FormField): string {
  return configError(field, fieldValue(field, props.config))
}
</script>

<template>
  <div class="dt-ml-form">
    <DtNotice
      v-if="switchError && !props.isReadonly"
      class="dt-ml-form__switch-error"
      intent="warning"
    >
      <span>{{ switchError }}</span>
    </DtNotice>
    <div
      v-for="field in shownFields"
      :key="field.key"
      class="dt-ml-form__row"
      :data-widget="field.widget"
    >
      <slot
        v-if="field.widget === 'bdm-identifiers'"
        name="bdm-identifiers"
        :field="field"
        :value="listOf(field)"
        :change="changeValue"
        :status="setDraft"
      >
        <ArrayConfigInput
          :field="{ ...field, widget: 'text-list' }"
          :model-value="fieldValue(field, props.config)"
          :is-readonly="props.isReadonly"
          @update:model-value="changeValue(field.key, $event)"
          @status="setDraft(field.key, $event)"
        />
      </slot>
      <StructuredConfigInput
        v-else-if="field.widget === 'json'"
        :model-value="fieldValue(field, props.config)"
        :value-type="field.jsonType"
        :label="field.label"
        :hint="field.hint"
        :is-readonly="props.isReadonly"
        @update:model-value="changeValue(field.key, $event)"
        @status="setDraft(field.key, $event)"
      />
      <ArrayConfigInput
        v-else-if="
          field.widget === 'multi-select' || field.widget.endsWith('-list')
        "
        :field="field"
        :model-value="fieldValue(field, props.config)"
        :is-readonly="props.isReadonly"
        @update:model-value="changeValue(field.key, $event)"
        @status="setDraft(field.key, $event)"
      />
      <MomentInput
        v-else-if="field.widget === 'moment'"
        :model-value="textOf(field)"
        :label="field.label"
        :hint="field.hint"
        :is-readonly="props.isReadonly"
        @update:model-value="changeValue(field.key, $event)"
      />
      <ColumnAggregations
        v-else-if="field.widget === 'column-aggregations'"
        :model-value="props.config[field.key]"
        :columns="props.options.columns"
        :options="field.options"
        :label="field.label"
        :note="props.options.columnsNote"
        :is-readonly="props.isReadonly"
        @update:model-value="changeValue(field.key, $event)"
      />
      <ColumnPicker
        v-else-if="field.widget === 'columns'"
        :model-value="listOf(field)"
        :columns="props.options.columns"
        :label="field.label"
        :hint="field.hint"
        :error="errorOf(field)"
        :is-required="field.isRequired || (field.minItems ?? 0) > 0"
        :is-ordered="field.isOrdered"
        :note="props.options.columnsNote"
        :is-readonly="props.isReadonly"
        @update:model-value="changeValue(field.key, $event)"
      />
      <div v-else-if="field.widget === 'column'" class="dt-ml-form__stack">
        <DtSelect
          :model-value="textOf(field)"
          :options="columnOptions(field)"
          :display="COLUMN_DISPLAY"
          :label="field.label"
          :hint="field.hint"
          :error="errorOf(field)"
          :required="field.isRequired"
          :disabled="props.isReadonly"
          @update:model-value="changeValue(field.key, $event)"
        >
          <template v-if="field.help" #label-extra
            ><DtHelpTip :label="`${field.label}说明`" :text="field.help"
          /></template>

          <template v-if="canReset(field)" #actions>
            <ConfigResetButton
              :fallback="field.fallback"
              @reset="changeValue(field.key, field.fallback)"
            />
          </template>
        </DtSelect>
        <p v-if="props.options.columns.length === 0" class="dt-ml-form__note">
          {{ props.options.columnsNote }}
        </p>
      </div>
      <DtField
        v-else-if="
          field.widget === 'table' && props.options.tablesState === 'denied'
        "
        :label="field.label"
        :hint="field.hint"
      >
        <DtInput
          :model-value="textOf(field)"
          placeholder="请输入台账编码"
          :error="errorOf(field)"
          :required="field.isRequired"
          :disabled="props.isReadonly"
          @update:model-value="changeValue(field.key, $event)"
        >
          <template v-if="canReset(field)" #actions>
            <ConfigResetButton
              :fallback="field.fallback"
              @reset="changeValue(field.key, field.fallback)"
            />
          </template>
        </DtInput>
        <p class="dt-ml-form__note">{{ props.options.tablesNote }}</p>
      </DtField>
      <div v-else-if="field.widget === 'table'" class="dt-ml-form__stack">
        <DtSelect
          :model-value="textOf(field)"
          :options="tableOptions(field)"
          :display="TABLE_DISPLAY"
          :label="field.label"
          :hint="field.hint"
          :error="errorOf(field)"
          :required="field.isRequired"
          :disabled="props.isReadonly"
          @update:model-value="changeValue(field.key, $event)"
        >
          <template v-if="canReset(field)" #actions>
            <ConfigResetButton
              :fallback="field.fallback"
              @reset="changeValue(field.key, field.fallback)"
            />
          </template>
        </DtSelect>
        <p v-if="props.options.tablesNote" class="dt-ml-form__note">
          {{ props.options.tablesNote }}
          <button
            v-if="props.options.tablesState === 'failed'"
            type="button"
            class="dt-ml-form__reload"
            @click="emit('reloadTables')"
          >
            重试
          </button>
        </p>
      </div>
      <DtSelect
        v-else-if="field.widget === 'select'"
        :model-value="textOf(field)"
        :options="field.options"
        :label="field.label"
        :hint="field.hint"
        :error="errorOf(field)"
        :required="field.isRequired"
        :disabled="props.isReadonly"
        @update:model-value="changeValue(field.key, $event)"
      >
        <template v-if="field.help" #label-extra
          ><DtHelpTip :label="`${field.label}说明`" :text="field.help"
        /></template>

        <template v-if="canReset(field)" #actions>
          <ConfigResetButton
            :fallback="field.fallback"
            @reset="changeValue(field.key, field.fallback)"
          />
        </template>
      </DtSelect>
      <DtNumberInput
        v-else-if="field.widget === 'number' || field.widget === 'integer'"
        :model-value="numberOf(field)"
        :range="numberRange(field, fieldValue(field, props.config))"
        :label="field.label"
        :hint="field.hint"
        :error="errorOf(field)"
        :required="field.isRequired"
        :disabled="props.isReadonly"
        @update:model-value="changeNumber(field, $event)"
      >
        <template v-if="field.help" #label-extra
          ><DtHelpTip :label="`${field.label}说明`" :text="field.help"
        /></template>

        <template v-if="canReset(field)" #actions>
          <ConfigResetButton
            :fallback="field.fallback"
            @reset="changeValue(field.key, field.fallback)"
          />
        </template>
      </DtNumberInput>
      <DtField v-else-if="field.widget === 'switch'" :hint="field.hint">
        <DtSwitch
          :model-value="boolOf(field)"
          :label="field.label"
          :disabled="props.isReadonly"
          @update:model-value="changeValue(field.key, $event)"
        />
        <template v-if="canReset(field)" #actions>
          <ConfigResetButton
            :fallback="field.fallback"
            @reset="changeValue(field.key, field.fallback)"
          />
        </template>
      </DtField>
      <DtInput
        v-else
        :model-value="textOf(field)"
        :label="field.label"
        :help="field.help"
        :hint="field.hint"
        :error="errorOf(field)"
        :required="field.isRequired"
        :disabled="props.isReadonly"
        @update:model-value="changeValue(field.key, $event)"
      >
        <template v-if="canReset(field)" #actions>
          <ConfigResetButton
            :fallback="field.fallback"
            @reset="changeValue(field.key, field.fallback)"
          />
        </template>
      </DtInput>
      <ConfigResetButton
        v-if="canReset(field) && !INLINE_RESET_WIDGETS.includes(field.widget)"
        :fallback="field.fallback"
        @reset="changeValue(field.key, field.fallback)"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-form {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;

  &__switch-error {
    grid-column: 1 / -1;
  }

  &__row {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    align-items: stretch;

    > :first-child {
      flex: 1;
      min-width: 0;
    }
  }

  &__stack {
    display: flex;
    flex-direction: column;
  }

  &__note {
    margin: 0.25rem 0 0;
    color: var(--text-disabled);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__reload {
    margin-left: 0.25rem;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent-primary);
    font-size: inherit;
    cursor: pointer;

    &:hover {
      text-decoration: underline;
    }
  }

  &__row > .dt-ml-form__reset {
    align-self: flex-end;
  }
}
</style>
