<script setup lang="ts">
/**
 * @fileoverview 用途分配板：每个用途此刻走哪一路的哪个模型，按消费方分两组。
 *
 * ⚠ 供应商下拉只列**登记了配得上这个用途的模型**的那几路：嵌入用途只认嵌入
 * 模型、看图用途只认接图的对话模型。全列出来的话，选了再报 400，而那条 400
 * 里不会提是哪一格配错了。
 * ⚠ 没分配时写清「沿用该服务环境变量里的配置」：空着与「没接」不是一回事。
 */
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
}>()

const emit = defineEmits<{
  assign: [purpose: string, providerId: string, modelName: string]
  clear: [purpose: string]
  createProvider: []
  rebuildPoints: [mode: PointEmbeddingRebuildMode]
  refreshPoints: []
}>()

/** 消费方在界面上叫什么。⚠ 与后端 `enums.py` 的 consumer 取值逐字对应 */
const CONSUMER_LABELS: Record<string, string> = {
  assistant: 'AI 助手',
  knowledge: '知识库',
  platform: '智能搜索',
}

const knowledgeEmbedding = computed(
  () =>
    props.purposes.find((row) => row.purpose === 'knowledge.embedding') ?? null,
)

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

/** 这一档在标签上用哪种色，认不出的种类按中性走。 */
const KIND_INTENTS: Record<string, 'info' | 'neutral'> = {
  embedding: 'info',
  rerank: 'info',
}

interface Draft {
  providerId: string
  modelName: string
}

/** 每个用途各自的草稿，键是用途码。 */
const drafts = ref<Record<string, Draft>>({})

/** 草稿是否偏离了那一行上一次的已存值，即用户动过还没存。 */
function isEdited(draft: Draft | undefined, saved: LlmPurpose | undefined) {
  if (draft === undefined || saved === undefined) return false
  return (
    draft.providerId !== (saved.provider_id ?? '') ||
    draft.modelName !== (saved.model_name ?? '')
  )
}

// ⚠ 父层存完一行会换掉整组：只重填没动过的行，别的行没存的草稿要留着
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

/** 这一路上配得上这个用途的模型。 */
function fittingModels(provider: LlmProvider, purpose: LlmPurpose) {
  return provider.models.filter(
    (model) =>
      model.kind === purpose.kind &&
      (!purpose.is_vision_required || model.has_vision),
  )
}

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

function pickProvider(purpose: LlmPurpose, providerId: string): void {
  const draft = drafts.value[purpose.purpose]
  if (!draft) return
  draft.providerId = providerId
  // 换了供应商，上一路的模型名对不上新的一路，先清掉再让人挑
  const fitting = modelOptions(purpose)
  draft.modelName = fitting.length === 1 ? (fitting[0]?.value ?? '') : ''
}

function pickModel(purpose: LlmPurpose, modelName: string): void {
  const draft = drafts.value[purpose.purpose]
  if (draft) draft.modelName = modelName
}

function isChanged(purpose: LlmPurpose): boolean {
  const draft = drafts.value[purpose.purpose]
  if (!draft) return false
  return (
    draft.providerId !== (purpose.provider_id ?? '') ||
    draft.modelName !== (purpose.model_name ?? '')
  )
}

function canSave(purpose: LlmPurpose): boolean {
  const draft = drafts.value[purpose.purpose]
  return (
    draft !== undefined &&
    draft.providerId !== '' &&
    draft.modelName !== '' &&
    providerOptions(purpose).some((item) => item.value === draft.providerId) &&
    isChanged(purpose)
  )
}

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
            <!-- ⚠ 没有环境变量兜底的用途不能说「沿用环境变量」：
                 照着那句话去翻一个不存在的配置项，比不说更费时间 -->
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
          <!-- 没分配时也占着这一格（只是看不见）：否则有无分配的两行下拉错开一截 -->
          <DtIconButton
            :class="{ invisible: purpose.provider_id === null }"
            :disabled="purpose.provider_id === null"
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
