<script setup lang="ts">
/** @fileoverview 模型库页面，提供模型版本、公式绑定列表及对应管理操作。 */
import type {
  ModelingBinding,
  ModelingVersion,
  ModelingVersionSummary,
} from '@dt/contracts'
import { DtButton, DtSegmented, useToast } from '@dt/ui'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useRunOps } from '../scripts/useRunOps'
import ModelingBatchBar from '../components/ModelingBatchBar.vue'

import * as modeling from '@/api/modeling'
import { AppShell } from '@/components/layout'
import { describeError, useAsyncList } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useViewMode } from '@/composables/useViewMode'

import BindDialog from './components/BindDialog.vue'
import type { BindingReplacement } from './scripts/useFormulaBindingChoice'
import BindingTable from './components/BindingTable.vue'
import VersionDetailDialog from './components/VersionDetailDialog.vue'
import VersionTable from './components/VersionTable.vue'
import VersionNameDialog from './components/VersionNameDialog.vue'
import VersionFolders from './components/VersionFolders.vue'
import { useBindingOps } from './scripts/useBindingOps'
import { useVersionOps } from './scripts/useVersionOps'
import { useVersionBatch } from './scripts/useVersionBatch'
import { useBindingBatch } from './scripts/useBindingBatch'
import ModelSearch from './components/ModelSearch.vue'
import { reloadModelingPage } from '../scripts/reloadModelingPage'

// 初始每页条数
const PAGE_SIZE = 20
// 页面分区页签定义
const TABS = [
  { value: 'versions', label: '模型版本' },
  { value: 'bindings', label: '公式绑定' },
]

const route = useRoute()
const router = useRouter()
const workflowId = computed(() => {
  const value = route.query['pipeline_id']
  return typeof value === 'string' ? value : undefined
})
const runOps = useRunOps(refresh)
const activeTab = ref('versions')
const versionView = useViewMode('modeling-versions')
const bindingView = useViewMode('modeling-bindings')
const binding = ref<ModelingVersion | null>(null)
const detail = ref<ModelingVersion | null>(null)
const renaming = ref<ModelingVersion | null>(null)
const versionRead = useRacedFetch()
const toast = useToast()
const versionQuery = ref('')
const folderFilter = ref<string | null | undefined>()
const folderLabel = ref('全部模型')
const moving = ref<ModelingVersionSummary | null>(null)

/** 生成当前文件夹筛选条件对应的查询参数。 */
function folderQuery(): modeling.ModelingVersionPageQuery {
  if (folderFilter.value === null) return { isUnfiled: true }
  return folderFilter.value === undefined
    ? {}
    : { folderId: folderFilter.value }
}

/**
 * 按所选文件夹筛选模型版本列表。
 * @param id 目标文件夹标识
 * @param label 文件夹显示名称
 */
async function filterFolder(
  id: string | null | undefined,
  label: string,
): Promise<void> {
  folderFilter.value = id
  folderLabel.value = label
  await versions.reloadFromFirstPage()
}
const bindingQuery = ref('')

const versions = useAsyncList<ModelingVersionSummary>(
  (query, signal) =>
    modeling.listModelingVersions(
      {
        ...query,
        q: versionQuery.value,
        pipelineId: workflowId.value,
        ...folderQuery(),
      },
      signal,
    ),
  PAGE_SIZE,
)
const bindings = useAsyncList<ModelingBinding>(
  (query, signal) =>
    modeling.listModelingBindings({ ...query, q: bindingQuery.value }, signal),
  PAGE_SIZE,
)

/** 触发模型版本与公式绑定列表刷新。 */
function refresh(): void {
  void refreshBatch()
}

const ops = useBindingOps(refresh)
const versionOps = useVersionOps(refresh)
const versionBulk = useVersionBatch(
  () => versions.items.value,
  () =>
    `${workflowId.value ?? ''}:${folderFilter.value ?? folderLabel.value}:${versionQuery.value}:${versions.pager.value.page}:${versions.pager.value.size}`,
  refreshBatch,
  (): boolean => isWriting.value || versions.loading.value,
)
const bindingBulk = useBindingBatch(
  () => bindings.items.value,
  () =>
    `${workflowId.value ?? ''}:${bindingQuery.value}:${bindings.pager.value.page}:${bindings.pager.value.size}`,
  refreshBatch,
  (): boolean => isWriting.value || bindings.loading.value,
)
const isWriting = computed(
  () =>
    versionOps.isBusy.value ||
    ops.isBusy.value ||
    runOps.busyId.value !== '' ||
    versionBulk.batch.isBusy.value ||
    bindingBulk.batch.isBusy.value ||
    versionBulk.batch.isBlocked.value ||
    bindingBulk.batch.isBlocked.value,
)
/** 刷新模型版本与公式绑定列表。 */
async function refreshBatch(): Promise<void> {
  await Promise.all([
    reloadModelingPage(versions),
    reloadModelingPage(bindings),
  ])
}
/**
 * 按关键词重新查询模型版本列表。
 * @param query 搜索关键词
 */
async function searchVersions(query: string): Promise<void> {
  versionQuery.value = query.trim()
  await versions.reloadFromFirstPage()
}
/**
 * 按关键词重新查询公式绑定列表。
 * @param query 搜索关键词
 */
async function searchBindings(query: string): Promise<void> {
  bindingQuery.value = query.trim()
  await bindings.reloadFromFirstPage()
}
watch(workflowId, () => {
  versionRead.cancel()
  detail.value = null
  binding.value = null
  renaming.value = null
  moving.value = null
  void versions.reloadFromFirstPage()
})

/** 版本标识到展示名称的映射。 */
const versionLabels = computed(
  () =>
    new Map(
      versions.items.value.map((row) => [
        row.id,
        `${row.name} v${row.version}`,
      ]),
    ),
)

/**
 * 打开指定模型版本的详情弹窗。
 * @param row 目标模型版本
 */
async function openDetail(row: ModelingVersionSummary): Promise<void> {
  await readVersion(row, (version) => {
    detail.value = version
  })
}

/**
 * 读取模型版本详情并交给回调处理。
 * @param row 目标模型版本
 * @param show 详情读取成功后的处理回调
 */
async function readVersion(
  row: ModelingVersionSummary,
  show: (version: ModelingVersion) => void,
): Promise<void> {
  await versionRead.run(
    (signal) => modeling.getModelingVersion(row.id, signal),
    {
      ok: show,
      fail: (caught) => toast.error(describeError(caught)),
      settled: () => {},
    },
  )
}

/**
 * 提交当前编辑模型版本的名称与说明。
 * @param name 新的模型名称
 * @param description 新的模型说明
 */
async function saveName(name: string, description: string): Promise<void> {
  const version = renaming.value
  if (version === null || isWriting.value) return
  const result = await versionOps.rename(version.id, name, description)
  if (result !== null) renaming.value = null
}

/**
 * 将当前查看的模型版本注册为公式。
 * @param fxCode 目标公式编码
 */
async function register(fxCode: string): Promise<void> {
  const version = detail.value
  if (version === null || isWriting.value) return
  const done = await versionOps.register(version.id, fxCode)
  if (done !== null) detail.value = null
}

/**
 * 提交当前模型版本与指定公式的绑定。
 * @param fxCode 目标公式编码
 * @param replace 已有绑定时的替换参数
 */
async function submitBind(
  fxCode: string,
  replace?: BindingReplacement,
): Promise<void> {
  const version = binding.value
  if (version === null || isWriting.value) return
  if (await ops.bind(fxCode, version.id, replace)) binding.value = null
}

/**
 * 打开指定模型版本的公式绑定弹窗。
 * @param row 目标模型版本
 */
async function openBinding(row: ModelingVersionSummary): Promise<void> {
  if (isWriting.value) return
  await readVersion(row, (version) => {
    if (!isWriting.value) binding.value = version
  })
}

/**
 * 打开指定模型版本的改名弹窗。
 * @param row 目标模型版本
 */
async function openRename(row: ModelingVersionSummary): Promise<void> {
  if (isWriting.value) return
  await readVersion(row, (version) => {
    if (!isWriting.value) renaming.value = version
  })
}

onMounted(() => {
  void versions.reload()
  void bindings.reload()
})
onBeforeUnmount(versionRead.cancel)
</script>

<template>
  <AppShell
    title="训练模型与公式"
    subtitle="成功训练自动保存模型，可直接发布调用或绑定台账公式"
    :back-to="workflowId ? '/modeling/pipelines' : undefined"
    :compact-navigation-at="1400"
  >
    <div
      class="dt-ml-models flex h-full min-h-0 flex-col gap-3 overflow-hidden"
    >
      <DtSegmented
        v-model="activeTab"
        class="shrink-0"
        :options="TABS"
        variant="tabs"
        aria-label="模型分区"
      />

      <section v-show="activeTab === 'versions'" class="dt-ml-models__block">
        <ModelingBatchBar
          v-if="versionBulk.selection.value"
          :selected-count="versionBulk.batch.selectedCount.value"
          :state="versionBulk.batch.state.value"
          scope-label="当前页模型版本"
          @clear="versionBulk.batch.clear"
          @stop="versionBulk.batch.stop"
        >
          <DtButton
            size="sm"
            variant="soft"
            :disabled="
              !versionBulk.batch.canRun.value ||
              isWriting ||
              versions.loading.value
            "
            @click="void versionBulk.retire()"
          >
            批量下线模型
          </DtButton>
          <DtButton
            size="sm"
            variant="soft"
            intent="danger"
            :disabled="
              !versionBulk.batch.canRun.value ||
              isWriting ||
              versions.loading.value
            "
            @click="void versionBulk.remove()"
          >
            批量删除模型
          </DtButton>
        </ModelingBatchBar>
        <VersionTable
          v-model:view="versionView"
          :selection="versionBulk.selection.value"
          :actions-disabled="isWriting"
          :rows="versions.items.value"
          :is-loading="versions.loading.value"
          :error="versions.error.value"
          :pagination="versions.pager.value"
          @update:selected-ids="versionBulk.batch.selectedIds.value = $event"
          @update:page="(page) => void versions.goToPage(page)"
          @update:size="(size) => void versions.setSize(size)"
          @retry="void versions.reload()"
          @detail="(row) => void openDetail(row)"
          @bind="(row) => void openBinding(row)"
          @retire="(row) => !isWriting && void versionOps.retire(row)"
          @remove="(row) => !isWriting && void versionOps.remove(row)"
          @deploy="(row) => !isWriting && void runOps.publish(row.run_id)"
          @rename="(row) => void openRename(row)"
          @move="moving = $event"
        >
          <template #toolbar>
            <DtButton
              v-if="workflowId"
              size="sm"
              variant="soft"
              icon="close"
              title="清除筛选，显示全部工作流的模型版本"
              @click="void router.replace({ query: {} })"
            >
              仅当前工作流
            </DtButton>
            <VersionFolders
              :folder-id="folderFilter"
              :folder-label="folderLabel"
              :version="moving"
              :is-disabled="isWriting"
              @filter="(id, label) => void filterFolder(id, label)"
              @moved="refresh"
              @close-move="moving = null"
            />
            <ModelSearch
              label="搜索模型版本"
              :disabled="
                versionBulk.batch.isBusy.value || bindingBulk.batch.isBusy.value
              "
              @search="void searchVersions($event)"
            />
          </template>
        </VersionTable>
      </section>

      <section v-show="activeTab === 'bindings'" class="dt-ml-models__block">
        <ModelingBatchBar
          v-if="bindingBulk.selection.value"
          :selected-count="bindingBulk.batch.selectedCount.value"
          :state="bindingBulk.batch.state.value"
          scope-label="当前页公式绑定"
          @clear="bindingBulk.batch.clear"
          @stop="bindingBulk.batch.stop"
        >
          <DtButton
            size="sm"
            variant="soft"
            :disabled="
              !bindingBulk.batch.canRun.value ||
              isWriting ||
              bindings.loading.value
            "
            @click="void bindingBulk.toggle(true)"
          >
            批量启用绑定
          </DtButton>
          <DtButton
            size="sm"
            variant="soft"
            :disabled="
              !bindingBulk.batch.canRun.value ||
              isWriting ||
              bindings.loading.value
            "
            @click="void bindingBulk.toggle(false)"
          >
            批量停用绑定
          </DtButton>
          <DtButton
            size="sm"
            variant="soft"
            intent="danger"
            :disabled="
              !bindingBulk.batch.canRun.value ||
              isWriting ||
              bindings.loading.value
            "
            @click="void bindingBulk.unbind()"
          >
            批量解除绑定
          </DtButton>
        </ModelingBatchBar>
        <BindingTable
          v-model:view="bindingView"
          :selection="bindingBulk.selection.value"
          :actions-disabled="isWriting"
          :rows="bindings.items.value"
          :version-labels="versionLabels"
          :is-loading="bindings.loading.value"
          :error="bindings.error.value"
          :pagination="bindings.pager.value"
          @update:selected-ids="bindingBulk.batch.selectedIds.value = $event"
          @update:page="(page) => void bindings.goToPage(page)"
          @update:size="(size) => void bindings.setSize(size)"
          @retry="void bindings.reload()"
          @toggle="
            (row, isOn) =>
              !isWriting && void ops.update(row.id, { is_enabled: isOn })
          "
          @unbind="(row) => !isWriting && void ops.unbind(row.id)"
        >
          <template #toolbar>
            <span v-if="workflowId" class="text-caption text-text-secondary">
              公式绑定不按工作流筛选，这里是全部工作流的
            </span>
            <ModelSearch
              label="搜索公式绑定"
              :disabled="
                versionBulk.batch.isBusy.value || bindingBulk.batch.isBusy.value
              "
              @search="void searchBindings($event)"
            />
          </template>
        </BindingTable>
      </section>
    </div>

    <VersionDetailDialog
      :version="detail"
      :is-busy="isWriting"
      @register="(code) => void register(code)"
      @close="detail = null"
    />

    <BindDialog
      :version="binding"
      :is-busy="isWriting"
      @submit="(code, replace) => void submitBind(code, replace)"
      @close="binding = null"
    />
    <VersionNameDialog
      :version="renaming"
      :is-busy="isWriting"
      @submit="(name, description) => void saveName(name, description)"
      @close="renaming = null"
    />
  </AppShell>
</template>

<style scoped lang="scss">
.dt-ml-models {
  &__block {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    gap: 0.5rem;
    min-width: 0;
    min-height: 0;
    overflow: hidden;

    :deep(.dt-data-view.is-fill) {
      overflow: hidden;
    }

    :deep(.dt-data-view.is-fill .dt-data-view__panel),
    :deep(.dt-data-view.is-fill .dt-data-view__grid) {
      min-height: 0;
    }
  }
}
</style>
