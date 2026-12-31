<script setup lang="ts">
/** @fileoverview 模型管理页面，提供供应商配置、用途分配与当前生效状态管理。 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import type {
  DtSegmentedOption,
  LlmProvider,
  PointEmbeddingRebuildMode,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtNotice,
  DtPageState,
  DtSegmented,
  useConfirm,
  useToast,
} from '@dt/ui'

import * as llm from '@/api/llmProviders'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell } from '@/components/layout'
import { describeError } from '@/composables/useAsyncList'
import { EMBEDDING_PURPOSE } from '@/features/knowledge/embeddingSetup'
import { useAuthStore } from '@/stores/auth'
import EffectiveModelsCard from './components/EffectiveModelsCard.vue'
import ProviderFormDialog from './components/ProviderFormDialog.vue'
import ProviderWorkspace from './components/ProviderWorkspace.vue'
import PurposeBoard from './components/PurposeBoard.vue'
import { useModelCatalog } from './scripts/useModelCatalog'

// 页面顶部分区页签配置
const SECTIONS: readonly DtSegmentedOption[] = [
  { value: 'providers', label: '供应商', icon: 'server' },
  { value: 'purposes', label: '用途分配', icon: 'link' },
  { value: 'effective', label: '当前生效', icon: 'activity' },
]

const toast = useToast()
const confirm = useConfirm()
const auth = useAuthStore()
const catalog = useModelCatalog()
const route = useRoute()
const router = useRouter()

const section = ref('providers')
const selectedId = ref<string | null>(null)
const formOpen = ref(false)
const editing = ref<LlmProvider | null>(null)
const probing = ref<string | null>(null)
const creatingEmbedding = ref(false)

const canManage = computed(() => auth.can([PERMISSION_CODES.llmManage], 'all'))
const guided = computed(
  () =>
    route.path === '/system/models' &&
    route.query.purpose === EMBEDDING_PURPOSE,
)
const returnBase = computed(() =>
  typeof route.query.baseId === 'string' ? route.query.baseId : undefined,
)
const returnTo = computed(() => ({
  path: '/knowledge',
  query: { baseId: returnBase.value },
}))
const visiblePurposes = computed(() =>
  guided.value
    ? catalog.purposes.value.filter((row) => row.purpose === EMBEDDING_PURPOSE)
    : catalog.purposes.value,
)
const embeddingKinds = computed(() =>
  catalog.kinds.value.filter(
    (kind) =>
      kind.consumers.includes('knowledge') &&
      kind.model_kinds.includes('embedding'),
  ),
)
watch(
  guided,
  (show) => {
    if (show) section.value = 'purposes'
  },
  { immediate: true },
)

/** 打开新建供应商弹窗。 */
function openCreate(): void {
  section.value = 'providers'
  creatingEmbedding.value = false
  editing.value = null
  formOpen.value = true
}

/** 打开新建嵌入模型供应商弹窗。 */
function openEmbeddingProvider(): void {
  creatingEmbedding.value = true
  editing.value = null
  formOpen.value = true
}

/**
 * 打开编辑供应商弹窗。
 * @param provider 待编辑的供应商
 */
function openEdit(provider: LlmProvider): void {
  creatingEmbedding.value = false
  editing.value = provider
  formOpen.value = true
}

/**
 * 提示操作结果并刷新模型目录。
 * @param message 提示消息
 */
async function afterWrite(message: string): Promise<void> {
  toast.success(message)
  await catalog.reload()
}

/**
 * 保存后选中该供应商并刷新目录。
 * @param message 提示消息
 * @param providerId 已保存的供应商 ID
 */
async function afterSave(message: string, providerId: string): Promise<void> {
  selectedId.value = providerId
  await afterWrite(message)
}

/**
 * 探测指定供应商的连接状态并提示结果。
 * @param provider 待探测的供应商
 */
async function probe(provider: LlmProvider): Promise<void> {
  if (probing.value !== null) return
  probing.value = provider.id
  try {
    const result = await llm.probeProvider(provider.id)
    if (result.is_ok) toast.success(`${provider.name}：${result.message}`)
    else toast.error(`${provider.name}：${result.message}`)
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    probing.value = null
  }
}

/**
 * 删除指定供应商，存在关联用途时提示拦截。
 * @param provider 待删除的供应商
 */
async function remove(provider: LlmProvider): Promise<void> {
  if (removing.has(provider.id)) return
  const inUse = provider.assigned_purposes.length
  if (inUse > 0) {
    toast.warning(
      `供应商「${provider.name}」仍用于 ${inUse} 个用途。请先调整用途分配，再删除供应商。`,
    )
    return
  }
  const ok = await confirm.ask({
    title: '删除供应商',
    message: `删除供应商「${provider.name}」将同时删除其密钥，且无法恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok || removing.has(provider.id)) return
  removing.add(provider.id)
  try {
    await catalog.remove(provider)
    await afterWrite('供应商已删除')
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    removing.delete(provider.id)
  }
}

const assigning = ref<ReadonlySet<string>>(new Set())
const removing = new Set<string>()

/**
 * 更新指定用途的变更锁定状态。
 * @param purpose 用途标识
 * @param busy 是否处于变更中
 */
function setAssigning(purpose: string, busy: boolean): void {
  const next = new Set(assigning.value)
  if (busy) next.add(purpose)
  else next.delete(purpose)
  assigning.value = next
}

/**
 * 保存用途的供应商与模型分配并更新生效状态。
 * @param purpose 用途标识
 * @param providerId 供应商 ID
 * @param modelName 模型名称
 */
async function assign(
  purpose: string,
  providerId: string,
  modelName: string,
): Promise<void> {
  if (assigning.value.has(purpose)) return
  setAssigning(purpose, true)
  const target =
    guided.value && purpose === EMBEDDING_PURPOSE ? returnTo.value : null
  try {
    await catalog.assign(purpose, providerId, modelName)
    if (target && guided.value && target.query.baseId === returnBase.value) {
      toast.success('用途已更新，两侧十秒内生效')
      await router.push(target)
    } else {
      await catalog.reloadEffective()
      if (
        (purpose === 'platform.embedding' || purpose === EMBEDDING_PURPOSE) &&
        catalog.pointEmbedding.value?.is_rebuild_required
      ) {
        toast.success(
          '用途已更新，请点击「重新生成向量」使新的智能搜索嵌入模型生效',
        )
      } else {
        toast.success('用途已更新，两侧十秒内生效')
      }
    }
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    setAssigning(purpose, false)
  }
}

/**
 * 确认后清除指定用途的模型分配。
 * @param purpose 用途标识
 */
async function clear(purpose: string): Promise<void> {
  if (assigning.value.has(purpose)) return
  const row = catalog.purposes.value.find((one) => one.purpose === purpose)
  const label = row?.label ?? purpose
  const ok = await confirm.ask({
    title: '清除用途分配',
    message: `确定清除「${label}」的模型分配吗？清除后将恢复默认配置或停用该功能。`,
    confirmText: '清除',
    danger: true,
  })
  if (!ok || assigning.value.has(purpose)) return
  setAssigning(purpose, true)
  try {
    await catalog.clear(purpose)
    toast.success('已清除用途分配')
    await catalog.reloadEffective()
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    setAssigning(purpose, false)
  }
}

/**
 * 触发点位语义向量重建或失败重试。
 * @param mode 重建模式
 */
async function rebuildPoints(mode: PointEmbeddingRebuildMode): Promise<void> {
  if (mode === 'full') {
    const current = catalog.pointEmbedding.value
    const total = current?.total_points ?? 0
    const modelLabel = current?.configured?.model_name ?? '当前配置的嵌入模型'
    const ok = await confirm.ask({
      title: '重新生成点位向量',
      message: `将使用「${modelLabel}」重新生成全部 ${total} 个采集点位的语义向量。生成期间智能检索将自动退回关键词匹配，完成后自动恢复语义检索。`,
      confirmText: '开始生成',
    })
    if (!ok) return
  }
  try {
    await catalog.rebuildPoints(mode)
    toast.success(
      mode === 'retry_failed'
        ? '已触发失败点位向量重试'
        : '已启动点位向量重新生成',
    )
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

onMounted(() => void catalog.reload())
onUnmounted(() => catalog.dispose())
</script>

<template>
  <AppShell
    title="模型管理"
    subtitle="配置 AI 助手、知识库与智能搜索使用的模型"
  >
    <template #actions>
      <PermGuard :codes="[PERMISSION_CODES.llmManage]" explain>
        <DtButton
          size="sm"
          :disabled="
            catalog.isDisabled.value || catalog.kinds.value.length === 0
          "
          icon="plus"
          @click="openCreate"
        >
          新建供应商
        </DtButton>
      </PermGuard>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <PermGuard :codes="[PERMISSION_CODES.llmView]" explain>
        <div
          v-if="guided"
          class="flex shrink-0 flex-wrap items-center gap-3 text-sm"
        >
          <RouterLink class="text-accent-on-surface underline" :to="returnTo">
            返回原知识库
          </RouterLink>
          <RouterLink
            class="text-accent-on-surface underline"
            to="/system/models"
          >
            查看全部模型用途
          </RouterLink>
        </div>
        <DtSegmented
          v-model="section"
          :options="SECTIONS"
          class="shrink-0"
          aria-label="模型管理分区"
          variant="tabs"
        />

        <DtNotice
          v-if="catalog.isDisabled.value && section !== 'effective'"
          intent="warning"
        >
          当前部署尚未启用模型供应商目录。请为 ai-server 配置
          <code>AI_LLM_PROVIDER_SECRET</code>。
        </DtNotice>

        <ProviderWorkspace
          v-if="!catalog.isDisabled.value"
          v-show="section === 'providers'"
          v-model:selected-id="selectedId"
          :providers="catalog.providers.value"
          :kinds="catalog.kinds.value"
          :purposes="catalog.purposes.value"
          :is-loading="catalog.isLoading.value"
          :error="catalog.error.value"
          :probing-id="probing"
          :can-manage="canManage"
          @probe="probe"
          @edit="openEdit"
          @remove="remove"
          @retry="catalog.reload()"
          @account-changed="catalog.reloadEffective()"
        />

        <div
          v-if="!catalog.isDisabled.value"
          v-show="section === 'purposes'"
          class="min-h-0 flex-1 overflow-y-auto"
        >
          <DtCard
            title="按用途选择模型"
            subtitle="每个用途可独立选择供应商和模型。"
          >
            <DtPageState
              :loading="
                catalog.isLoading.value && !catalog.purposes.value.length
              "
              :error="catalog.error.value"
              :empty="visiblePurposes.length === 0"
              empty-title="暂无可配置的用途"
              @retry="catalog.reload()"
            >
              <PurposeBoard
                :purposes="visiblePurposes"
                :providers="catalog.providers.value"
                :can-manage="canManage"
                :enabled-only="guided"
                :can-add-provider="guided && embeddingKinds.length !== 0"
                :point-embedding="catalog.pointEmbedding.value"
                :is-rebuilding-points="catalog.isRebuildingPoints.value"
                :assigning="assigning"
                @assign="assign"
                @clear="clear"
                @create-provider="openEmbeddingProvider"
                @rebuild-points="rebuildPoints"
                @refresh-points="catalog.reloadPointEmbedding()"
              />
            </DtPageState>
          </DtCard>
        </div>

        <div
          v-show="section === 'effective'"
          class="min-h-0 flex-1 overflow-y-auto"
        >
          <DtCard
            title="运行状态"
            subtitle="由 AI 助手、知识库与智能搜索各自返回。"
          >
            <EffectiveModelsCard
              :assistant="catalog.assistant.value"
              :knowledge="catalog.knowledge.value"
              :point-embedding="catalog.pointEmbedding.value"
              :can-manage="canManage"
              :is-rebuilding-points="catalog.isRebuildingPoints.value"
              @rebuild-points="rebuildPoints"
              @refresh-points="catalog.reloadPointEmbedding()"
            />
          </DtCard>
        </div>
      </PermGuard>
    </div>

    <ProviderFormDialog
      v-model="formOpen"
      :provider="editing"
      :kinds="creatingEmbedding ? embeddingKinds : catalog.kinds.value"
      :default-model-kind="creatingEmbedding ? 'embedding' : undefined"
      @saved="afterSave"
    />
  </AppShell>
</template>
