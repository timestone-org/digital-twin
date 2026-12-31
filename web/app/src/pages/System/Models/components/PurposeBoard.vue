<script setup lang="ts">
/** @fileoverview 用途分配板，按消费方分组展示并编辑各用途绑定的供应商和模型。 */
import { computed, ref, watch } from 'vue'
import type {
  DtSelectOption,
  LlmProvider,
  LlmPurpose,
  PointEmbeddingRebuildMode,
  PointEmbeddingStatus,
} from '@dt/contracts'
import { DtButton, DtSelect, DtTag, DtIconButton } from '@dt/ui'

import PointEmbeddingStatusPanel from './PointEmbeddingStatusPanel.vue'
import { MODEL_KIND_LABELS } from '../scripts/modelLabels'

const props = defineProps<{
  purposes: readonly LlmPurpose[]
  providers: readonly LlmProvider[]
  canManage: boolean
  enabledOnly?: boolean
  canAddProvider?: boolean
  pointEmbedding?: PointEmbeddingStatus | null
  isRebuildingPoints?: boolean
  assigning?: ReadonlySet<string>
}>()

const emit = defineEmits<{
  assign: [purpose: string, providerId: string, modelName: string]
  clear: [purpose: string]
  createProvider: []
  rebuildPoints: [mode: PointEmbeddingRebuildMode]
  refreshPoints: []
}>()

// 消费方分组显示名称
const CONSUMER_LABELS: Record<string, string> = {
  assistant: 'AI 助手',
  knowledge: '知识库',
  platform: '智能搜索',
}

const knowledgeEmbedding = computed(
  () =>
    props.purposes.find((row) => row.purpose === 'knowledge.embedding') ?? null,
)

/**
 * 获取用途未单独指定时的提示文案。
 * @param purpose 用途信息
 */
function unassignedHint(purpose: LlmPurpose): string {
  if (purpose.purpose === 'platform.embedding') {
    const fallback = knowledgeEmbedding.value
    if (fallback?.provider_name && fallback.model_name) {
      return `未单独指定 · 当前沿用「知识库 · 文档嵌入」（${fallback.provider_name} / ${fallback.model_name}）`
    }
  }
  return purpose.has_env_default
    ? '未指定 · 使用服务端环境变量中的默认配置'
    : '未指定 · 当前部署不启用此功能'
}

// 模型种类标签色意映射
const KIND_INTENTS: Record<string, 'info' | 'neutral'> = {
  embedding: 'info',
  rerank: 'info',
}

/** 用途分配的未保存草稿。 */
interface Draft {
  providerId: string
  modelName: string
}

/** 各用途的未保存草稿映射。 */
const drafts = ref<Record<string, Draft>>({})

/**
 * 判断草稿是否偏离已保存的用途配置。
 * @param draft 当前草稿
 * @param saved 已保存的用途配置
 */
function isEdited(draft: Draft | undefined, saved: LlmPurpose | undefined) {
  if (draft === undefined || saved === undefined) return false
  return (
    draft.providerId !== (saved.provider_id ?? '') ||
    draft.modelName !== (saved.model_name ?? '')
  )
}

watch(
  () => props.purposes,
  (listed, previous) => {
    const next: Record<string, Draft> = {}
    for (const one of listed) {
      const draft = drafts.value[one.purpose]
      const saved = previous?.find((row) => row.purpose === one.purpose)
      next[one.purpose] =
        draft !== undefined && isEdited(draft, saved)
          ? draft
          : {
              providerId: one.provider_id ?? '',
              modelName: one.model_name ?? '',
            }
    }
    drafts.value = next
  },
  { immediate: true },
)

const groups = computed(() => {
  const found = new Map<string, LlmPurpose[]>()
  for (const one of props.purposes) {
    const rows = found.get(one.consumer) ?? []
    rows.push(one)
    found.set(one.consumer, rows)
  }
  return [...found.entries()].map(([consumer, rows]) => ({
    consumer,
    label: CONSUMER_LABELS[consumer] ?? consumer,
    rows,
  }))
})

/**
 * 筛选供应商中适用于指定用途的模型。
 * @param provider 供应商信息
 * @param purpose 用途信息
 */
function fittingModels(provider: LlmProvider, purpose: LlmPurpose) {
  return provider.models.filter(
    (model) =>
      model.kind === purpose.kind &&
      (!purpose.is_vision_required || model.has_vision),
  )
}

/**
 * 生成指定用途可选的供应商下拉选项。
 * @param purpose 用途信息
 */
function providerOptions(purpose: LlmPurpose): readonly DtSelectOption[] {
  return props.providers
    .filter(
      (provider) =>
        (!props.enabledOnly || provider.is_enabled) &&
        fittingModels(provider, purpose).length > 0,
    )
    .map((provider) => ({
      value: provider.id,
      label: provider.is_enabled ? provider.name : `${provider.name}（已停用）`,
    }))
}

/**
 * 生成指定用途当前所选供应商的可选模型选项。
 * @param purpose 用途信息
 */
function modelOptions(purpose: LlmPurpose): readonly DtSelectOption[] {
  const draft = drafts.value[purpose.purpose]
  const provider = props.providers.find((one) => one.id === draft?.providerId)
  if (!provider) return []
  return fittingModels(provider, purpose).map((model) => ({
    value: model.name,
    label:
      model.kind === 'embedding' && model.dimensions !== null
        ? `${model.name}（${model.dimensions} 维）`
        : model.name,
  }))
}

/**
 * 更新用途草稿中的供应商并同步模型选项。
 * @param purpose 用途信息
 * @param providerId 选中的供应商 ID
 */
function pickProvider(purpose: LlmPurpose, providerId: string): void {
  const draft = drafts.value[purpose.purpose]
  if (!draft) return
  draft.providerId = providerId
  const fitting = modelOptions(purpose)
  draft.modelName = fitting.length === 1 ? (fitting[0]?.value ?? '') : ''
}

/**
 * 更新用途草稿中的模型名称。
 * @param purpose 用途信息
 * @param modelName 选中的模型名称
 */
function pickModel(purpose: LlmPurpose, modelName: string): void {
  const draft = drafts.value[purpose.purpose]
  if (draft) draft.modelName = modelName
}

/**
 * 判断用途草稿相对当前配置是否有变更。
 * @param purpose 用途信息
 */
function isChanged(purpose: LlmPurpose): boolean {
  const draft = drafts.value[purpose.purpose]
  if (!draft) return false
  return (
    draft.providerId !== (purpose.provider_id ?? '') ||
    draft.modelName !== (purpose.model_name ?? '')
  )
}

/**
 * 判断用途草稿是否满足保存条件。
 * @param purpose 用途信息
 */
function canSave(purpose: LlmPurpose): boolean {
  const draft = drafts.value[purpose.purpose]
  return (
    draft !== undefined &&
    !(props.assigning?.has(purpose.purpose) ?? false) &&
    draft.providerId !== '' &&
    draft.modelName !== '' &&
    providerOptions(purpose).some((item) => item.value === draft.providerId) &&
    isChanged(purpose)
  )
}

/**
 * 提交指定用途的供应商与模型分配。
 * @param purpose 用途信息
 */
function save(purpose: LlmPurpose): void {
  const draft = drafts.value[purpose.purpose]
  if (!draft || !canSave(purpose)) return
  emit('assign', purpose.purpose, draft.providerId, draft.modelName)
}
</script>

<template>
  <div class="purpose-board">
    <section
      v-for="group in groups"
      :key="group.consumer"
      class="purpose-group"
    >
      <h3 class="m-0 text-sm font-semibold text-text-title">
        {{ group.label }}
      </h3>
      <div
        v-for="purpose in group.rows"
        :key="purpose.purpose"
        class="purpose-row"
        :data-purpose="purpose.purpose"
      >
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-sm text-text-primary">{{ purpose.label }}</span>
            <DtTag size="sm" :intent="KIND_INTENTS[purpose.kind] ?? 'neutral'">
              {{ MODEL_KIND_LABELS[purpose.kind] ?? purpose.kind }}
            </DtTag>
            <DtTag v-if="purpose.is_vision_required" size="sm">需接图</DtTag>
          </div>
          <p class="m-0 text-2xs text-text-secondary">
            {{ purpose.description }}
          </p>
          <p
            v-if="purpose.provider_name === null"
            class="m-0 text-2xs text-text-disabled"
          >
            {{ unassignedHint(purpose) }}
          </p>
          <p v-else class="m-0 text-2xs text-text-disabled">
            当前：{{ purpose.provider_name }} / {{ purpose.model_name }}
          </p>
        </div>
        <DtButton
          v-if="
            canManage && canAddProvider && providerOptions(purpose).length === 0
          "
          size="sm"
          variant="outline"
          @click="emit('createProvider')"
        >
          新建嵌入供应商
        </DtButton>

        <div v-if="canManage" class="purpose-row__controls">
          <DtSelect
            :model-value="drafts[purpose.purpose]?.providerId ?? ''"
            :options="providerOptions(purpose)"
            size="sm"
            aria-label="供应商"
            :display="{ placeholder: '选供应商' }"
            @update:model-value="pickProvider(purpose, $event)"
          />
          <DtSelect
            :model-value="drafts[purpose.purpose]?.modelName ?? ''"
            :options="modelOptions(purpose)"
            size="sm"
            aria-label="模型"
            :display="{ placeholder: '选模型' }"
            :disabled="modelOptions(purpose).length === 0"
            @update:model-value="pickModel(purpose, $event)"
          />
          <DtButton
            size="sm"
            :disabled="!canSave(purpose)"
            @click="save(purpose)"
          >
            保存
          </DtButton>
          <DtIconButton
            :class="{ invisible: purpose.provider_id === null }"
            :disabled="
              purpose.provider_id === null ||
              (assigning?.has(purpose.purpose) ?? false)
            "
            variant="ghost"
            intent="neutral"
            size="sm"
            icon="close"
            label="清除"
            @click="emit('clear', purpose.purpose)"
          />
        </div>
      </div>
      <PointEmbeddingStatusPanel
        v-if="group.consumer === 'platform' && pointEmbedding"
        :status="pointEmbedding"
        :can-manage="canManage"
        :is-rebuilding="Boolean(isRebuildingPoints)"
        compact
        @rebuild="emit('rebuildPoints', $event)"
        @refresh="emit('refreshPoints')"
      />
    </section>
  </div>
</template>

<style scoped lang="scss">
.purpose-board {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 26rem), 1fr));
  align-items: start;
  gap: 1.25rem;
}

.purpose-group {
  display: grid;
  gap: 0.5rem;
  container-type: inline-size;
}

.purpose-row {
  display: grid;
  gap: 0.75rem 1rem;
  align-items: center;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  overflow-wrap: anywhere;
}

.purpose-row__controls {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr)) auto auto;
  gap: 0.5rem;
  align-items: center;
}

@container (min-width: 46rem) {
  .purpose-row {
    grid-template-columns: minmax(0, 1fr) minmax(24rem, 1.2fr);
  }
}

@container (max-width: 22rem) {
  .purpose-row__controls {
    grid-template-columns: minmax(0, 1fr) auto auto;
  }

  .purpose-row__controls > :first-child {
    grid-column: 1 / -1;
  }
}
</style>
