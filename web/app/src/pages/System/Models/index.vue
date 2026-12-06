<script setup lang="ts">
/** @fileoverview 模型供应商、用途分配和消费方的生效状态（ADR-0041）。 */
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import type { DtSegmentedOption, LlmProvider } from '@dt/contracts'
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

function openCreate(): void {
  section.value = 'providers'
  creatingEmbedding.value = false
  editing.value = null
  formOpen.value = true
}

function openEmbeddingProvider(): void {
  creatingEmbedding.value = true
  editing.value = null
  formOpen.value = true
}

function openEdit(provider: LlmProvider): void {
  creatingEmbedding.value = false
  editing.value = provider
  formOpen.value = true
}

async function afterWrite(message: string): Promise<void> {
  toast.success(message)
  await catalog.reload()
}

/** 保存后选中该供应商，再刷新目录。
 * @param message 保存结果
 * @param providerId 已保存的供应商
 */
async function afterSave(message: string, providerId: string): Promise<void> {
  selectedId.value = providerId
  await afterWrite(message)
}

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

async function remove(provider: LlmProvider): Promise<void> {
  const inUse = provider.assigned_purposes.length
  // 删不掉时只说原因，与角色页「下面还有账号」同一个说法；不弹一个两颗键同义的框
  if (inUse > 0) {
    toast.warning(
      `「${provider.name}」还被 ${inUse} 个用途指着，删不掉：先把那些用途改指别处。`,
    )
    return
  }
  const ok = await confirm.ask({
    title: '删除供应商',
    message: `将删除「${provider.name}」及它的密钥，且不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await catalog.remove(provider)
    await afterWrite('供应商已删除')
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

/** 在途的用途写入；连点保存时第二下直接丢掉，不发两个 PUT。 */
const assigning = new Set<string>()

async function assign(
  purpose: string,
  providerId: string,
  modelName: string,
): Promise<void> {
  if (assigning.has(purpose)) return
  assigning.add(purpose)
  const target =
    guided.value && purpose === EMBEDDING_PURPOSE ? returnTo.value : null
  try {
    await catalog.assign(purpose, providerId, modelName)
    toast.success('用途已更新，两侧十秒内生效')
    if (target && guided.value && target.query.baseId === returnBase.value) {
      await router.push(target)
    } else {
      await catalog.reloadEffective()
    }
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    assigning.delete(purpose)
  }
}

async function clear(purpose: string): Promise<void> {
  try {
    await catalog.clear(purpose)
    toast.success('已清除用途分配')
    await catalog.reloadEffective()
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

onMounted(() => void catalog.reload())
</script>

<template>
  <AppShell title="模型管理" subtitle="配置 AI 助手与知识库使用的模型">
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
          当前部署尚未启用模型供应商目录。请为 platform-server 配置
          <code>PLATFORM_LLM_PROVIDER_SECRET</code>。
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

        <!-- 切换页签时保留用途草稿。 -->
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
                @assign="assign"
                @clear="clear"
                @create-provider="openEmbeddingProvider"
              />
            </DtPageState>
          </DtCard>
        </div>

        <div
          v-show="section === 'effective'"
          class="min-h-0 flex-1 overflow-y-auto"
        >
          <DtCard title="运行状态" subtitle="由 AI 助手和知识库各自返回。">
            <EffectiveModelsCard
              :assistant="catalog.assistant.value"
              :knowledge="catalog.knowledge.value"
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
