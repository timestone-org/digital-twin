<script setup lang="ts">
/** @fileoverview 分析建模的工作流列表页面，提供文件夹管理、查询、批量操作与进入画布入口。 */
import type { ModelingPipelineSummary } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton } from '@dt/ui'
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import * as modeling from '@/api/modeling'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell } from '@/components/layout'
import { useAsyncList } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import { listEmptyState } from '@/utils/listEmpty'
import { reloadModelingPage } from '../scripts/reloadModelingPage'

import PipelineFormDialog from './components/PipelineFormDialog.vue'
import PipelineImportDialog from './components/PipelineImportDialog.vue'
import PipelineActions from './components/PipelineActions.vue'
import PipelineListView from './components/PipelineListView.vue'
import PipelineBatchScheduleDialog from './components/PipelineBatchScheduleDialog.vue'
import PipelineFolderDialog from './components/PipelineFolderDialog.vue'
import PipelineFolderRail from './components/PipelineFolderRail.vue'
import PipelineListHeader from './components/PipelineListHeader.vue'
import PipelineSearch from './components/PipelineSearch.vue'
import PipelineWorkspace from './components/PipelineWorkspace.vue'
import ModelingBatchBar from '../components/ModelingBatchBar.vue'
import PipelineScheduleDialog from '../components/PipelineScheduleDialog.vue'
import PublishTemplateDialog from '../components/PublishTemplateDialog.vue'
import { usePipelineTransfer } from './scripts/usePipelineTransfer'
import { usePipelineOps } from './scripts/usePipelineOps'
import type { PipelineDraft } from './scripts/usePipelineOps'
import { usePipelineBatch } from './scripts/usePipelineBatch'
import type { PipelineBatchScheduleDraft } from './scripts/pipelineBatchSchedule'
import { folderPath, indexFolders } from './scripts/pipelineFolderTree'
import { usePipelineFolders } from './scripts/usePipelineFolders'

// 无工作流时的默认空态文案
const BLANK_EMPTY = {
  title: '暂无工作流',
  hint: '从模板创建或导入工作流，配置后即可训练并发布。',
}

const view = useViewMode('modeling-pipelines')
const router = useRouter()
const route = useRoute()
const folders = usePipelineFolders()
const folderIndex = computed(() => indexFolders(folders.entries.value))
const sidebarVisible = ref(true)
const expandedWorkflowFolders = ref<ReadonlySet<string>>(new Set())
const folderView = computed(() => {
  const key = route.query['folder']
  if (key === 'hvac') {
    return (
      folders.entries.value.find(
        (folder) => folder.parent_id === null && folder.name === '空调预测',
      )?.id ?? 'all'
    )
  }
  return typeof key === 'string' ? key : 'all'
})
const selectedFolderId = computed(() =>
  folderView.value === 'all' || folderView.value === 'unfiled'
    ? null
    : folderView.value,
)
const selectedFolder = computed(() =>
  selectedFolderId.value === null
    ? undefined
    : folderIndex.value.get(selectedFolderId.value),
)
const breadcrumbs = computed(() =>
  folderPath(folderIndex.value, selectedFolder.value?.parent_id ?? null),
)
const listTitle = computed(() =>
  folderView.value === 'all'
    ? '全部工作流'
    : folderView.value === 'unfiled'
      ? '未归类'
      : (selectedFolder.value?.name ?? '工作流文件夹'),
)
const keyword = ref('')
const appliedKeyword = ref('')
const scheduling = ref<ModelingPipelineSummary | null>(null)
const savingTemplate = ref<ModelingPipelineSummary | null>(null)
const isBatchScheduling = ref(false)
const batchScheduleCount = ref(0)

const list = useAsyncList<ModelingPipelineSummary>((query, signal) =>
  modeling.listModelingPipelines(
    {
      ...query,
      q: appliedKeyword.value,
      includeInstances: false,
      ...(folderView.value === 'all'
        ? {}
        : {
            folderId:
              folderView.value === 'unfiled' ? 'root' : folderView.value,
          }),
    },
    signal,
  ),
)
/** 写操作完成后刷新工作流列表与文件夹树。 */
function refreshAfterWrite(): Promise<void[]> {
  return Promise.all([reloadModelingPage(list), folders.load()])
}

const ops = usePipelineOps(() => void refreshAfterWrite())
const transfer = usePipelineTransfer((id) => {
  void refreshAfterWrite()
  void router.push(`/modeling/pipelines/${id}`)
})

/**
 * 保存工作流草稿并在新建成功后跳转至画布页。
 * @param draft 工作流表单草稿
 * @param template 所选模板标识
 */
async function save(draft: PipelineDraft, template: string): Promise<void> {
  if (writeLocked.value || !bulk.canManage.value) return
  const createdId = await ops.save(draft, template)
  if (createdId !== null) await router.push(`/modeling/pipelines/${createdId}`)
}

/** 应用当前关键词并从第一页重新加载列表。 */
async function search(): Promise<void> {
  appliedKeyword.value = keyword.value.trim()
  await list.reloadFromFirstPage()
}

/** 清空搜索关键词并刷新工作流列表。 */
function clearSearch(): void {
  keyword.value = ''
  void search()
}

/**
 * 切换当前浏览的工作流文件夹视图。
 * @param next 目标文件夹标识
 */
async function selectFolder(next: string): Promise<void> {
  if (writeLocked.value || next === folderView.value) return
  await router.replace({
    query: { ...route.query, folder: next === 'all' ? undefined : next },
  })
}

const emptyState = computed(() =>
  listEmptyState({
    isFiltered: appliedKeyword.value !== '',
    subject: '工作流',
    keyword: appliedKeyword.value,
    blank:
      folderView.value === 'all'
        ? BLANK_EMPTY
        : folderView.value === 'unfiled'
          ? {
              title: '没有未归类的工作流',
              hint: '从文件夹移出工作流后，会在这里显示。',
            }
          : {
              title: '当前文件夹暂无工作流',
              hint: '可在当前文件夹中新建工作流，或从「全部工作流」移入。',
            },
  }),
)

const bulk = usePipelineBatch(
  () => list.items.value,
  () =>
    JSON.stringify([
      appliedKeyword.value,
      folderView.value,
      list.pager.value.page,
      list.pager.value.size,
    ]),
  async () => {
    await refreshAfterWrite()
  },
  () =>
    list.loading.value ||
    ops.isSaving.value ||
    transfer.isOpen.value ||
    folders.dialog.operation.value !== null ||
    ops.draft.value !== null ||
    scheduling.value !== null ||
    savingTemplate.value !== null,
)
const writeLocked = computed(
  () =>
    ops.isSaving.value ||
    folders.dialog.operation.value !== null ||
    bulk.batch.isBusy.value ||
    bulk.batch.isBlocked.value,
)
/** 在当前选中文件夹下打开新建工作流弹窗。 */
function openCreation(): void {
  if (!writeLocked.value && bulk.canManage.value)
    ops.openCreate(selectedFolderId.value ?? undefined)
}
/** 在当前选中文件夹下打开导入工作流弹窗。 */
function openImport(): void {
  if (!writeLocked.value && bulk.canManage.value)
    transfer.open(selectedFolderId.value)
}
/**
 * 打开移动工作流到文件夹的弹窗。
 * @param rows 待移动的工作流列表
 */
function openMove(rows: readonly ModelingPipelineSummary[]): void {
  if (writeLocked.value || !bulk.canManage.value || rows.length === 0) return
  const sourceFolderId = rows[0]?.folder_id ?? null
  folders.dialog.open(
    {
      kind: 'move',
      count: rows.length,
      ...(rows.every((row) => (row.folder_id ?? null) === sourceFolderId)
        ? { sourceFolderId }
        : {}),
    },
    rows.map(({ id }) => id),
  )
}
/** 打开批量移动当前已选工作流的弹窗。 */
function openBatchMove(): void {
  const ids = new Set(bulk.batch.selectedIds.value)
  openMove(list.items.value.filter(({ id }) => ids.has(id)))
}
/**
 * 提交当前文件夹操作并按结果刷新列表与目录。
 * @param value 新建/重命名名称或移动目标文件夹标识
 */
async function saveFolder(value?: string | null): Promise<void> {
  if (!bulk.canManage.value) return
  const effect = await folders.dialog.save(value)
  if (effect === null) return
  if (effect.kind === 'move') bulk.batch.clear()
  if (
    effect.kind === 'create' ||
    (effect.kind === 'remove' && folderView.value === effect.id)
  ) {
    await Promise.all([
      folders.load(),
      selectFolder(effect.kind === 'create' ? effect.id : 'all'),
    ])
  } else {
    await refreshAfterWrite()
  }
}
/**
 * 执行单条工作流的列表行操作。
 * @param action 操作类型
 * @param row 目标工作流摘要
 */
async function rowAction(
  action: 'schedule' | 'template' | 'copy' | 'edit' | 'remove',
  row: ModelingPipelineSummary,
): Promise<void> {
  if (writeLocked.value) return
  if (action === 'schedule') {
    if (bulk.canTrain.value) scheduling.value = row
    return
  }
  if (!bulk.canManage.value) return
  if (action === 'template') savingTemplate.value = row
  if (action === 'copy') ops.openCopy(row)
  if (action === 'edit') ops.openEdit(row)
  if (action === 'remove') await ops.remove(row)
}
/** 打开批量开启定时训练弹窗。 */
function openBatchSchedule(): void {
  if (!bulk.canAct.value || !bulk.canTrain.value) return
  batchScheduleCount.value = bulk.batch.selectedCount.value
  isBatchScheduling.value = true
}
/**
 * 提交批量开启定时训练配置。
 * @param draft 批量定时训练草稿
 */
async function saveBatchSchedule(
  draft: PipelineBatchScheduleDraft,
): Promise<void> {
  if (!bulk.canAct.value || !bulk.canTrain.value) return
  const report = await bulk.enableSchedules(draft)
  if (report !== null) isBatchScheduling.value = false
}
watch(
  () => [
    bulk.batch.selectedCount.value,
    bulk.batch.isBusy.value,
    bulk.canTrain.value,
  ],
  () => {
    if (!isBatchScheduling.value || bulk.batch.isBusy.value) return
    if (bulk.batch.selectedCount.value === 0 || !bulk.canTrain.value)
      isBatchScheduling.value = false
    else batchScheduleCount.value = bulk.batch.selectedCount.value
  },
)
watch(folderView, () => void list.reloadFromFirstPage())
onMounted(() => {
  void list.reload()
  void folders.load()
})
</script>

<template>
  <AppShell title="工作流" :compact-navigation-at="1400">
    <template #actions>
      <RouterLink v-slot="{ navigate }" to="/modeling/instances" custom>
        <DtButton variant="ghost" intent="neutral" size="sm" @click="navigate">
          历史实例
        </DtButton>
      </RouterLink>
    </template>

    <PipelineWorkspace class="h-full min-h-0" :rail-visible="sidebarVisible">
      <template #folders>
        <PipelineFolderRail
          v-model:expanded="expandedWorkflowFolders"
          :folders="folders.entries.value"
          :view="folderView"
          :can-manage="bulk.canManage.value"
          :disabled="writeLocked"
          :loading="folders.loading.value"
          :error="folders.error.value"
          @select="(next) => void selectFolder(next)"
          @create="
            (parentId) => folders.dialog.open({ kind: 'create', parentId })
          "
          @rename="(folder) => folders.dialog.open({ kind: 'rename', folder })"
          @remove="(folder) => folders.dialog.open({ kind: 'remove', folder })"
          @retry="void folders.load()"
        />
      </template>
      <PipelineListHeader
        :view="folderView"
        :title="listTitle"
        :count="
          list.loading.value || list.error.value ? null : list.total.value
        "
        :breadcrumbs="breadcrumbs"
        :rail-visible="sidebarVisible"
        :disabled="writeLocked"
        @select="(next) => void selectFolder(next)"
        @toggle-rail="sidebarVisible = !sidebarVisible"
      >
        <template #actions>
          <PermGuard :codes="[PERMISSION_CODES.modelingManage]" explain>
            <DtButton
              variant="outline"
              intent="neutral"
              icon="upload"
              size="sm"
              aria-label="导入 JSON"
              :disabled="writeLocked"
              @click="openImport"
            >
              导入 JSON
            </DtButton>
            <DtButton
              icon="plus"
              size="sm"
              :disabled="writeLocked"
              @click="openCreation"
            >
              新建工作流
            </DtButton>
          </PermGuard>
        </template>
      </PipelineListHeader>
      <ModelingBatchBar
        :selected-count="bulk.batch.selectedCount.value"
        :state="bulk.batch.state.value"
        scope-label="当前页工作流"
        @clear="bulk.batch.clear()"
        @stop="bulk.batch.stop()"
      >
        <PermGuard :codes="[PERMISSION_CODES.modelingManage]">
          <DtButton
            size="sm"
            icon="folder"
            :disabled="
              !bulk.canAct.value ||
              folders.loading.value ||
              folders.error.value !== ''
            "
            @click="openBatchMove"
          >
            移动到文件夹
          </DtButton>
        </PermGuard>
        <PermGuard :codes="[PERMISSION_CODES.modelingRun]">
          <DtButton
            size="sm"
            variant="outline"
            :disabled="!bulk.canAct.value"
            @click="openBatchSchedule"
          >
            批量开启定时训练
          </DtButton>
          <DtButton
            size="sm"
            variant="outline"
            :disabled="!bulk.canAct.value"
            @click="void bulk.disableSchedules()"
          >
            批量关闭定时训练
          </DtButton>
          <DtButton
            size="sm"
            variant="outline"
            :disabled="!bulk.canAct.value"
            @click="void bulk.train()"
          >
            批量训练
          </DtButton>
        </PermGuard>
        <PermGuard :codes="[PERMISSION_CODES.modelingManage]">
          <DtButton
            size="sm"
            intent="danger"
            variant="outline"
            :disabled="!bulk.canAct.value"
            @click="void bulk.remove()"
          >
            批量删除工作流
          </DtButton>
        </PermGuard>
      </ModelingBatchBar>

      <PipelineListView
        v-model:view="view"
        :list="list"
        :empty="emptyState"
        :selection="bulk.selection.value"
        :folders="folderIndex"
        :show-folder="folderView === 'all'"
        @select="bulk.batch.selectedIds.value = $event"
      >
        <template #toolbar>
          <PipelineSearch
            v-model="keyword"
            :has-keyword="appliedKeyword !== ''"
            @search="void search()"
            @clear="clearSearch"
          />
        </template>
        <template #actions="{ row }">
          <PipelineActions
            :row="row"
            :is-saving="writeLocked"
            :exporting-id="transfer.exportingId.value"
            :can-move="!folders.loading.value && folders.error.value === ''"
            @open="(item) => void router.push(`/modeling/pipelines/${item.id}`)"
            @export="(item) => void transfer.exportSaved(item)"
            @schedule="void rowAction('schedule', $event)"
            @save-template="void rowAction('template', $event)"
            @copy="void rowAction('copy', $event)"
            @edit="void rowAction('edit', $event)"
            @remove="void rowAction('remove', $event)"
            @move="(item) => openMove([item])"
          />
        </template>
      </PipelineListView>
    </PipelineWorkspace>

    <PipelineFolderDialog
      :operation="folders.dialog.operation.value"
      :folders="folders.entries.value"
      :busy="folders.dialog.saving.value"
      :error="folders.dialog.error.value"
      @close="folders.dialog.close()"
      @save="(name) => void saveFolder(name)"
      @move="(id) => void saveFolder(id)"
      @remove="void saveFolder()"
    />
    <PipelineFormDialog
      :draft="ops.draft.value"
      :is-saving="ops.isSaving.value"
      :can-manage="bulk.canManage.value"
      @submit="(draft, template) => void save(draft, template)"
      @close="ops.close"
    />
    <PipelineImportDialog :transfer="transfer" />
    <PipelineScheduleDialog :pipeline="scheduling" @close="scheduling = null" />
    <PipelineBatchScheduleDialog
      v-if="isBatchScheduling"
      :count="batchScheduleCount"
      :is-busy="bulk.batch.isBusy.value"
      @submit="(draft) => void saveBatchSchedule(draft)"
      @stop="bulk.batch.stop()"
      @close="isBatchScheduling = false"
    />
    <PublishTemplateDialog
      :pipeline="savingTemplate"
      @close="savingTemplate = null"
    />
  </AppShell>
</template>
