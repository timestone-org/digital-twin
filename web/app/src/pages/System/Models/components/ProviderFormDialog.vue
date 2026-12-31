<script setup lang="ts">
/** @fileoverview 模型供应商的创建、编辑与连接测试表单弹窗。 */
import { computed, ref, watch } from 'vue'
import type {
  DtSelectOption,
  LlmModelKind,
  LlmProvider,
  LlmProviderKind,
} from '@dt/contracts'
import {
  DtHelpTip,
  DtButton,
  DtCheckbox,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtSwitch,
  DtTag,
  DtTextarea,
  DtIconButton,
} from '@dt/ui'

import ModelReasoningField from './ModelReasoningField.vue'
import * as llm from '@/api/llmProviders'
import { describeError } from '@/composables/useAsyncList'
import { useFormDirty } from '@/composables/useFormDirty'
import { MODEL_KIND_LABELS } from '../scripts/modelLabels'
import {
  DEFAULT_KIND,
  emptyForm,
  emptyRow,
  formOf,
  isModelKind,
  kindOf,
  suggestedRow,
  toCreateInput,
  toUpdateInput,
  validateForm,
  type ProviderForm,
} from '../scripts/providerForm'
import { useProviderProbe } from '../scripts/useProviderProbe'

const props = defineProps<{
  modelValue: boolean
  provider: LlmProvider | null
  /** 可选的供应商类型清单。 */
  kinds: readonly LlmProviderKind[]
  defaultModelKind?: LlmModelKind | undefined
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [message: string, providerId: string]
}>()

const EXTRA_BODY_EXAMPLE = '例如 {"enable_thinking": true}' // 额外请求体输入占位示例

const form = ref<ProviderForm>(emptyForm())
const busy = ref(false)
const error = ref<string | null>(null)
const { probe, probing, mustSaveBeforeProbe, onProbe } = useProviderProbe(
  form,
  props,
  error,
)

const isEdit = computed(() => props.provider !== null)

const kind = computed(() => kindOf(props.kinds, form.value.kind))

const kindOptions = computed<DtSelectOption[]>(() =>
  props.kinds.map((one) => ({ value: one.code, label: one.label })),
)

const modelKindOptions = computed<DtSelectOption[]>(() =>
  (kind.value?.model_kinds ?? Object.keys(MODEL_KIND_LABELS)).map((one) => ({
    value: one,
    label: MODEL_KIND_LABELS[one] ?? one,
  })),
)

const effortOptions = computed<DtSelectOption[]>(() => [
  { value: '', label: '按部署默认' },
  ...(kind.value?.efforts ?? []).map((one) => ({ value: one, label: one })),
])

const dialectOptions = computed<DtSelectOption[]>(() => {
  const listed = kind.value?.rerank_dialects ?? []
  const first = listed[0]
  return [
    { value: '', label: first ? `按默认（${first.label}）` : '按默认' },
    ...listed.map((one) => ({ value: one.code, label: one.label })),
  ]
})

const dialectHint = computed(
  () =>
    (kind.value?.rerank_dialects ?? []).find(
      (one) => one.code === form.value.rerankDialect,
    )?.description ?? '仅在登记重排模型后生效，需与供应商的接口格式一致。',
)

const hasEndpoint = computed(() => kind.value?.is_endpoint_required !== false)
const isMineru = computed(() => form.value.kind === 'mineru')
const supportsMrl = computed(
  () =>
    form.value.kind === DEFAULT_KIND &&
    form.value.models.some((row) => row.kind === 'embedding'),
)
const isFunAsr = computed(() => form.value.kind === 'funasr')
const usesFixedModel = computed(() => isMineru.value || isFunAsr.value)
const endpointField = computed(() => {
  if (isFunAsr.value) {
    return {
      label: 'WebSocket 地址',
      placeholder: 'wss://asr.example.com/funasr',
      hint: '填写支持 FunASR 2pass 的完整 WebSocket 地址',
    }
  }
  return {
    label: '端点地址',
    placeholder: isMineru.value
      ? 'https://host/mineru/deployments/…'
      : 'https://host/v1',
    hint: isMineru.value
      ? '填写完整部署地址，保留部署 ID，结尾省略 /health 或 /tasks'
      : '兼容 OpenAI 接口的基础地址，通常以 /v1 结尾。',
  }
})
const hasPresets = computed(
  () => !isEdit.value && (kind.value?.presets.length ?? 0) > 0,
)
const hasEfforts = computed(() => (kind.value?.efforts.length ?? 0) > 0)
const hasDialects = computed(
  () => (kind.value?.rerank_dialects.length ?? 0) > 0,
)

/**
 * 切换供应商类型并重置类型专属字段。
 * @param code 供应商类型编码
 */
function pickKind(code: string): void {
  const { name, notes } = form.value
  form.value = { ...newForm(code), name, notes }
}

/**
 * 创建指定类型的初始表单草稿。
 * @param code 供应商类型编码
 */
function newForm(code: string): ProviderForm {
  const draft = emptyForm(code)
  if (props.defaultModelKind) draft.models = [emptyRow(props.defaultModelKind)]
  return draft
}

/**
 * 将预设端点地址填入表单。
 * @param baseUrl 预设端点地址
 */
function applyPreset(baseUrl: string): void {
  form.value.baseUrl = baseUrl
}

const { isDirty } = useFormDirty(
  () => form.value,
  () => props.modelValue,
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    error.value = null
    form.value = props.provider
      ? formOf(props.provider)
      : newForm(props.kinds[0]?.code ?? DEFAULT_KIND)
  },
  { immediate: true },
)

const unregistered = computed(() => {
  const known = new Set(form.value.models.map((one) => one.name.trim()))
  return (probe.value?.model_names ?? []).filter((name) => !known.has(name))
})

/** 新增一条空白模型登记行。 */
function addRow(): void {
  form.value.models.push(emptyRow())
}

/**
 * 按建议模型名新增登记行。
 * @param name 模型名称
 */
function addSuggested(name: string): void {
  form.value.models.push(suggestedRow(name))
}

/**
 * 移除指定索引的模型登记行。
 * @param index 行索引
 */
function removeRow(index: number): void {
  form.value.models.splice(index, 1)
}

/**
 * 修改指定模型登记行的模型种类并清理不适用字段。
 * @param index 行索引
 * @param kind 目标模型种类
 */
function setKind(index: number, kind: string): void {
  const row = form.value.models[index]
  if (row === undefined || !isModelKind(kind)) return
  row.kind = kind
  if (kind === 'embedding') row.hasVision = false
  else row.dimensions = ''
}

/** 校验并提交供应商创建或更新请求。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
  const rejected = validateForm(form.value, kind.value, isEdit.value)
  if (rejected !== null) {
    error.value = rejected
    return
  }
  busy.value = true
  error.value = null
  try {
    if (props.provider) {
      const provider = await llm.updateProvider(
        props.provider.id,
        toUpdateInput(form.value, kind.value),
      )
      emit('saved', '供应商已更新', provider.id)
    } else {
      const provider = await llm.createProvider(
        toCreateInput(form.value, kind.value),
      )
      emit('saved', '供应商已创建', provider.id)
    }
    emit('update:modelValue', false)
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :dirty="isDirty"
    :prevent-close="busy"
    :title="isEdit ? '编辑供应商' : '新建供应商'"
    :description="kind?.description ?? '配置 AI 助手与知识库可用的模型来源'"
    width="52rem"
    @update:model-value="
      (open) => {
        if (!busy) emit('update:modelValue', open)
      }
    "
  >
    <form class="dt-form-grid" @submit.prevent="onSubmit">
      <DtSelect
        v-if="!isEdit"
        :model-value="form.kind"
        :options="kindOptions"
        label="供应商类型"
        hint="创建后无法修改供应商类型。如需更换类型，请新建供应商。"
        @update:model-value="pickKind"
      />
      <p v-else class="dt-form-grid__wide m-0">
        <DtTag size="sm">类型：{{ kind?.label ?? form.kind }}</DtTag>
      </p>

      <DtInput
        v-model="form.name"
        label="名称"
        required
        placeholder="例如：文本生成服务"
      />
      <div
        v-if="hasPresets"
        class="dt-form-grid__wide flex flex-wrap items-center gap-1.5"
      >
        <span class="text-2xs text-text-secondary">常用供应商预设</span>
        <button
          v-for="preset in kind?.presets ?? []"
          :key="preset.code"
          type="button"
          class="model-chip"
          @click="applyPreset(preset.base_url)"
        >
          {{ preset.label }}
        </button>
      </div>
      <DtInput
        v-if="hasEndpoint"
        v-model="form.baseUrl"
        :label="endpointField.label"
        required
        :placeholder="endpointField.placeholder"
        :hint="endpointField.hint"
      />
      <DtInput
        v-if="hasEndpoint"
        v-model="form.apiKey"
        label="API 密钥"
        type="password"
        :required="!isEdit && !isFunAsr"
        autocomplete="off"
        :hint="
          isEdit && provider?.api_key_hint
            ? `留空即沿用已保存的密钥（${provider.api_key_hint}）`
            : isFunAsr
              ? '仅在端点要求 Bearer 鉴权时填写'
              : '保存后无法再次查看密钥明文'
        "
      />
      <DtSelect
        v-if="hasEfforts"
        v-model="form.defaultEffort"
        :options="effortOptions"
        label="默认推理档位"
        hint="未单独指定推理强度时使用此设置。"
      />
      <DtSelect
        v-if="hasDialects"
        v-model="form.rerankDialect"
        :options="dialectOptions"
        label="重排接口格式"
        :hint="dialectHint"
      >
        <template #label-extra
          ><DtHelpTip
            label="重排接口格式说明"
            text="不同供应商的重排接口可能使用不同的请求路径和数据结构。请按所接入服务的接口规范选择。"
        /></template>
      </DtSelect>

      <DtInput
        v-if="supportsMrl"
        v-model="form.mrlSourceDimensions"
        label="原始嵌入维数（可选）"
        help="模型原始输出向量的长度。登记的向量维数较小时，系统会将向量截短至登记维数。"
        hint="仅适用于支持 Matryoshka 的嵌入模型。"
      />
      <template v-if="isMineru">
        <DtInput
          v-model="form.lang"
          label="OCR 语言"
          required
          :maxlength="32"
          hint="简体中文使用 ch"
        />
        <div class="flex items-center gap-3">
          <DtSwitch v-model="form.formulaEnabled" label="公式识别" />
          <DtSwitch v-model="form.tableEnabled" label="表格识别" />
        </div>
      </template>
      <div class="dt-form-grid__wide flex items-center gap-3">
        <DtButton
          v-if="hasEndpoint"
          variant="outline"
          intent="neutral"
          size="sm"
          :loading="probing"
          :disabled="mustSaveBeforeProbe"
          @click="onProbe"
        >
          测试连接
        </DtButton>
        <DtSwitch v-model="form.isEnabled" label="启用" size="sm" />
      </div>
      <DtNotice v-if="hasEndpoint && mustSaveBeforeProbe" intent="info">
        端点地址已修改，请先保存后再测试连接；也可填写新密钥测试当前表单。
      </DtNotice>
      <DtNotice v-if="probe" :intent="probe.is_ok ? 'success' : 'warning'">
        {{ probe.message }}
      </DtNotice>
      <div
        v-if="unregistered.length > 0"
        class="dt-form-grid__wide flex flex-wrap gap-1.5"
      >
        <span class="text-2xs text-text-secondary">接口返回的可用模型</span>
        <button
          v-for="name in unregistered"
          :key="name"
          type="button"
          class="model-chip"
          @click="addSuggested(name)"
        >
          {{ name }}
        </button>
      </div>

      <section
        v-if="!usesFixedModel"
        class="dt-form-grid__wide flex flex-col gap-2"
      >
        <div class="flex items-center justify-between">
          <span class="text-sm text-text-title">已登记模型</span>
          <DtIconButton
            variant="ghost"
            size="sm"
            intent="primary"
            icon="plus"
            label="添加模型"
            @click="addRow"
          />
        </div>
        <p
          v-if="form.models.length === 0"
          class="m-0 text-2xs text-text-secondary"
        >
          暂无已登记模型。请先登记模型，再为其分配用途。
        </p>
        <div
          v-for="(row, index) in form.models"
          :key="row.key"
          class="model-row"
        >
          <DtInput v-model="row.name" size="sm" placeholder="模型代号" />
          <DtSelect
            :model-value="row.kind"
            :options="modelKindOptions"
            size="sm"
            aria-label="模型种类"
            @update:model-value="setKind(index, $event)"
          />
          <DtInput
            v-if="row.kind === 'embedding'"
            v-model="row.dimensions"
            size="sm"
            placeholder="向量维数"
          />
          <DtCheckbox
            v-else-if="row.kind === 'chat'"
            v-model="row.hasVision"
            label="支持图像输入"
          />

          <span v-else />
          <DtButton
            variant="ghost"
            intent="danger"
            size="xs"
            icon="trash"
            aria-label="移除模型"
            title="移除模型"
            @click="removeRow(index)"
          />
          <ModelReasoningField
            v-if="row.kind === 'chat'"
            v-model="row.knowledgeEffort"
            class="model-row__effort"
          />
        </div>
      </section>

      <DtTextarea
        v-if="hasEndpoint && !usesFixedModel"
        v-model="form.extraBody"
        class="dt-form-grid__wide"
        label="额外请求体（可选）"
        mono
        :placeholder="EXTRA_BODY_EXAMPLE"
        hint="以 JSON 对象填写供应商特有的请求参数，例如推理开关。"
      />
      <DtTextarea
        v-model="form.notes"
        class="dt-form-grid__wide"
        label="备注（可选）"
      />

      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
      <DtTag v-if="isEdit && provider?.assigned_purposes.length" size="sm">
        保存后将立即影响使用该供应商的 {{ provider?.assigned_purposes.length }}
        个用途
      </DtTag>
      <button type="submit" class="sr-only" tabindex="-1" aria-hidden="true" />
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

<style scoped lang="scss">
.model-row__effort {
  grid-column: 1 / -1;
}
.model-row {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) 7rem minmax(0, 1fr) auto;
  gap: 0.5rem;
  align-items: center;
}

.model-chip {
  padding: 0.125rem 0.5rem;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;

  &:hover {
    border-color: var(--border-strong);
  }
}
</style>
