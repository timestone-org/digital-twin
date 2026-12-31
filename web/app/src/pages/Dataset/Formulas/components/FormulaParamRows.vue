<script setup lang="ts">
/** @fileoverview 公式形参编辑列表，支持增删形参并维护名称、类型、显示名及默认值或提示。 */
import { ref, watch } from 'vue'
import type { DtSelectOption } from '@dt/contracts'
import {
  DtButton,
  DtHelpTip,
  DtInput,
  DtNotice,
  DtSelect,
  DtIconButton,
} from '@dt/ui'

import {
  PARAM_HINT_MAX,
  PARAM_LABEL_MAX,
  PARAMS_MAX,
  lacksDefault,
  paramDefaultText,
  parseParamDefault,
  toParamKind,
  type ParamDraft,
} from '../scripts/formulaForm'

// 可选的形参类型选项
const KINDS: readonly DtSelectOption[] = [
  { value: 'column', label: '列引用' },
  { value: 'value', label: '取值' },
]

const props = defineProps<{
  params: readonly ParamDraft[]
  error: string
  disabled: boolean
}>()

const emit = defineEmits<{
  update: [params: ParamDraft[]]
  add: []
}>()

const defaultDrafts = ref<Record<string, string>>({})

watch(
  () => props.params,
  (list) => {
    const next: Record<string, string> = {}
    for (const param of list) {
      const draft = defaultDrafts.value[param.rowId]
      if (draft !== undefined && parseParamDefault(draft) === param.default) {
        next[param.rowId] = draft
      }
    }
    defaultDrafts.value = next
  },
)

/**
 * 获取形参默认值输入框的当前展示文本，编辑态优先保留原始输入文本。
 * @param param 形参草稿项
 */
function defaultTextOf(param: ParamDraft): string {
  return defaultDrafts.value[param.rowId] ?? paramDefaultText(param.default)
}

/**
 * 记录正在输入的形参默认值原始文本并同步更新解析值。
 * @param rowId 目标形参行标识
 * @param value 用户输入的文本
 */
function onDefaultInput(rowId: string, value: string): void {
  defaultDrafts.value = { ...defaultDrafts.value, [rowId]: value }
  patch(rowId, { default: parseParamDefault(value) })
}

/**
 * 在形参默认值失焦时收敛输入文本并按解析值规范化显示。
 * @param rowId 目标形参行标识
 */
function onDefaultBlur(rowId: string): void {
  const draft = defaultDrafts.value[rowId]
  if (draft === undefined) return
  const next = { ...defaultDrafts.value }
  delete next[rowId]
  defaultDrafts.value = next
  patch(rowId, { default: parseParamDefault(draft) })
}

/**
 * 更新指定形参行的字段并向外派发新列表。
 * @param rowId 目标形参行标识
 * @param change 待更新的字段集合
 */
function patch(rowId: string, change: Partial<ParamDraft>): void {
  emit(
    'update',
    props.params.map((param) =>
      param.rowId === rowId ? { ...param, ...change } : { ...param },
    ),
  )
}

/**
 * 切换指定形参行的参数类型。
 * @param rowId 目标形参行标识
 * @param value 选择的参数类型值
 */
function onKind(rowId: string, value: string): void {
  const kind = toParamKind(value)
  if (kind !== undefined) patch(rowId, { kind })
}

/**
 * 删除指定形参行。
 * @param rowId 目标形参行标识
 */
function remove(rowId: string): void {
  emit(
    'update',
    props.params.filter((param) => param.rowId !== rowId),
  )
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs text-text-secondary">
        公式参数（形参）
        <DtHelpTip
          label="公式参数说明"
          text="在公式中用 {形参名} 引用参数，调用时按参数顺序传值。列引用仅接受台账列，取值参数可使用表达式。"
        />
      </span>
      <DtIconButton
        variant="ghost"
        intent="neutral"
        size="sm"
        :disabled="props.disabled || props.params.length >= PARAMS_MAX"
        icon="plus"
        label="添加参数"
        @click="emit('add')"
      />
    </div>

    <p v-if="props.params.length === 0" class="text-xs text-text-secondary">
      尚未设置参数。无参数的公式可用于定义常量。
    </p>

    <div
      v-for="param in props.params"
      :key="param.rowId"
      class="grid grid-cols-[1fr_7rem_1fr_1.4fr_auto] items-start gap-1.5"
    >
      <DtInput
        :model-value="param.name"
        size="sm"
        placeholder="形参名，如 本期"
        aria-label="形参名"
        :disabled="props.disabled"
        @update:model-value="patch(param.rowId, { name: $event })"
      />
      <DtSelect
        :model-value="param.kind"
        size="sm"
        :options="KINDS"
        aria-label="参数类型"
        :disabled="props.disabled"
        @update:model-value="onKind(param.rowId, $event)"
      />
      <DtInput
        :model-value="param.label"
        size="sm"
        placeholder="显示名"
        aria-label="形参显示名"
        :maxlength="PARAM_LABEL_MAX"
        :disabled="props.disabled"
        @update:model-value="patch(param.rowId, { label: $event })"
      />
      <DtInput
        v-if="param.kind === 'value'"
        :model-value="defaultTextOf(param)"
        size="sm"
        placeholder="默认值（时间窗 / 期数位必填）"
        aria-label="形参默认值"
        :error="lacksDefault(param) ? '落在时间窗或期数上时必填' : ''"
        :disabled="props.disabled"
        @update:model-value="onDefaultInput(param.rowId, $event)"
        @blur="onDefaultBlur(param.rowId)"
      />
      <DtInput
        v-else
        :model-value="param.hint"
        size="sm"
        placeholder="填写提示"
        aria-label="形参填写提示"
        :maxlength="PARAM_HINT_MAX"
        :disabled="props.disabled"
        @update:model-value="patch(param.rowId, { hint: $event })"
      />
      <DtButton
        variant="ghost"
        intent="danger"
        size="sm"
        icon="trash"
        :aria-label="`删除形参 ${param.name}`"
        :disabled="props.disabled"
        @click="remove(param.rowId)"
      />
    </div>

    <DtNotice v-if="props.error" intent="danger">{{ props.error }}</DtNotice>

    <p
      v-if="props.params.some((param) => param.kind === 'value')"
      class="text-xs leading-relaxed text-text-secondary"
    >
      取值参数用于时间窗口或 PREV 期数时，必须填写默认值以便校验。时间窗口可填写
      24h（无需引号），期数可填写 12。
    </p>
  </div>
</template>
