<script setup lang="ts">
/** @fileoverview 工作台弹窗容器，按当前弹窗标识调度各类业务弹窗并向外通知变更与项目切换。 */
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useToast } from '@dt/ui'
import { PERMISSION_CODES } from '@dt/contracts'
import type { DashboardTemplateSummary } from '@dt/contracts'

import { listDashboards } from '@/api/dashboard'
import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from '@/stores/auth'
import type { WorkbenchDialogName } from '../scripts/dialogs'
import type {
  NewDashboardPayload,
  NewProjectPayload,
  ProjectSettingsPayload,
} from '../scripts/payloads'
import ImportDashboardDialog from './ImportDashboardDialog.vue'
import ImportFilePicker from './ImportFilePicker.vue'
import NewDashboardDialog from './NewDashboardDialog.vue'
import NewProjectDialog from './NewProjectDialog.vue'
import ProjectSettingsDialog from './ProjectSettingsDialog.vue'
import SaveAsTemplateDialog from './SaveAsTemplateDialog.vue'
import ShareDashboardDialog from './ShareDashboardDialog.vue'
import TemplateLibraryDialog from './TemplateLibraryDialog.vue'
import UnresolvedBindingsDialog from './UnresolvedBindingsDialog.vue'
import ValidateBindingsDialog from './ValidateBindingsDialog.vue'
import { useDashboardDialogFlow } from '../scripts/useDashboardDialogFlow'
import { useProjectDialogFlow } from '../scripts/useProjectDialogFlow'
import { useCopySources } from '../scripts/useCopySources'
import { useProjectThemes } from '../scripts/useProjectThemes'
import {
  useTemplateDialogFlow,
  type TemplateDraft,
} from '../scripts/useTemplateDialogFlow'
import {
  groupByProject,
  hasNameClash,
  toImportTargets,
} from '../scripts/workbenchViews'
import type { ImportChoice } from '../scripts/workbenchWrites'

const props = defineProps<{
  openName: WorkbenchDialogName | null
  target: DashboardSummary | null
  projects: readonly ProjectSummary[]
  selectedProjectId: string | null
  dashboards: readonly DashboardSummary[]
}>()

const emit = defineEmits<{
  close: []
  changed: [scope: 'projects' | 'dashboards']
  'select-project': [projectId: string]
}>()

const IMPORT_TARGET_PAGE_SIZE = 200 // 导入覆盖目标单页查询上限

const router = useRouter()
const toast = useToast()
const auth = useAuthStore()
const project = useProjectDialogFlow()
const themes = useProjectThemes(() => props.selectedProjectId)
const dashboard = useDashboardDialogFlow()
const template = useTemplateDialogFlow()
const copySources = useCopySources()
const importTargetsFetch = useRacedFetch()
onScopeDispose(importTargetsFetch.cancel)

const library = ref<InstanceType<typeof TemplateLibraryDialog> | null>(null)
const picked = ref<{ id: string; name: string } | null>(null)
const importCandidates = ref<DashboardSummary[] | null>(null)
const loadingImportTargets = ref(false)

const newDashboardOpen = computed(
  () => isOpen('new-dashboard') || picked.value !== null,
)

const canManage = computed(() => auth.can([PERMISSION_CODES.dashboardManage]))
const canEdit = computed(() => auth.can([PERMISSION_CODES.dashboardEdit]))

const selectedProject = computed(
  () =>
    props.projects.find((item) => item.id === props.selectedProjectId) ?? null,
)

const byProject = computed(() =>
  groupByProject(
    copySources.items.value.length > 0
      ? copySources.items.value
      : props.dashboards,
  ),
)
const importPool = computed(() => {
  if (importCandidates.value !== null) return importCandidates.value
  return loadingImportTargets.value ? [] : props.dashboards
})
const importTargets = computed(() => toImportTargets(importPool.value))
const importConflict = computed(() =>
  hasNameClash(importPool.value, dashboard.payload.value?.name),
)

/**
 * 分页拉取指定项目的全部无过滤大屏列表。
 * @param projectId 目标项目标识
 * @param signal 请求取消信号
 */
async function fetchAllProjectDashboards(
  projectId: string,
  signal: AbortSignal,
): Promise<DashboardSummary[]> {
  const collected: DashboardSummary[] = []
  const seen = new Set<string>()
  let page = 1
  while (!signal.aborted) {
    const current = await listDashboards({
      projectId,
      page,
      size: IMPORT_TARGET_PAGE_SIZE,
      signal,
    })
    const before = collected.length
    for (const item of current.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        collected.push(item)
      }
    }
    if (
      collected.length === before ||
      collected.length >= current.total ||
      current.items.length < current.size
    ) {
      break
    }
    page += 1
  }
  return collected
}

/**
 * 加载指定项目的全量大屏列表作为导入重名校验与覆盖目标数据源。
 * @param projectId 目标项目标识
 */
async function loadImportTargets(projectId: string): Promise<void> {
  importCandidates.value = null
  loadingImportTargets.value = true
  await importTargetsFetch.run(
    (signal) => fetchAllProjectDashboards(projectId, signal),
    {
      ok: (items) => {
        importCandidates.value = items
      },
      fail: () => {
        importCandidates.value = null
      },
      settled: () => {
        loadingImportTargets.value = false
      },
    },
  )
}

/** 取消导入覆盖目标的在途查询并重置缓存状态。 */
function clearImportTargets(): void {
  importTargetsFetch.cancel()
  importCandidates.value = null
  loadingImportTargets.value = false
}

/**
 * 判断指定弹窗当前是否处于打开状态。
 * @param name 弹窗标识
 */
function isOpen(name: WorkbenchDialogName): boolean {
  return props.openName === name
}

/**
 * 处理弹窗开关变化，关闭时通知外层关闭当前弹窗。
 * @param open 目标开关状态
 */
function onToggle(open: boolean): void {
  if (!open) emit('close')
}

watch(
  () => props.openName,
  (name) => {
    if (name !== 'import') dashboard.clearPayload()
    if (name !== 'validate') dashboard.clearValidation()
    if (name === 'project-settings') void themes.load()
    if (name === 'new-dashboard') void copySources.load()
    const dash = props.target
    if (name === 'validate' && dash !== null) void dashboard.validate(dash.id)
  },
  { immediate: true },
)

watch(
  [() => props.openName, () => props.selectedProjectId],
  ([name, projectId]) => {
    if (name === 'import' && projectId !== null) {
      void loadImportTargets(projectId)
      return
    }
    clearImportTargets()
  },
  { immediate: true },
)

/**
 * 创建项目并在成功后通知刷新、选中新项目及关闭弹窗。
 * @param input 新建项目表单数据
 */
async function onNewProject(input: NewProjectPayload): Promise<void> {
  const id = await project.create(input)
  if (id === null) return
  emit('changed', 'projects')
  emit('select-project', id)
  emit('close')
}

/**
 * 创建大屏并在成功后通知刷新、切换到目标项目及关闭弹窗。
 * @param payload 新建大屏表单数据
 */
async function onNewDashboard(payload: NewDashboardPayload): Promise<void> {
  if (!(await dashboard.create(payload))) return
  picked.value = null
  emit('changed', 'dashboards')
  emit('select-project', payload.projectId)
  emit('close')
}

/**
 * 处理新建大屏弹窗开关变化，关闭时清除预选模板并通知关闭。
 * @param open 目标开关状态
 */
function onNewDashboardToggle(open: boolean): void {
  if (open) return
  picked.value = null
  emit('close')
}

/**
 * 保存当前项目设置并在成功后通知刷新及关闭弹窗。
 * @param payload 项目设置表单数据
 */
async function onSaveSettings(payload: ProjectSettingsPayload): Promise<void> {
  const current = selectedProject.value
  if (current === null || !(await project.save(current.id, payload))) return
  emit('changed', 'projects')
  emit('close')
}

/** 删除当前项目并在成功后通知刷新及关闭弹窗。 */
async function onDeleteProject(): Promise<void> {
  const current = selectedProject.value
  if (current === null || !(await project.remove(current))) return
  emit('changed', 'projects')
  emit('close')
}

/**
 * 将目标大屏另存为模板并在成功后关闭弹窗。
 * @param draft 模板草稿信息
 */
async function onSaveTemplate(draft: TemplateDraft): Promise<void> {
  const dash = props.target
  if (dash === null || !(await template.save(dash, draft))) return
  emit('close')
}

/**
 * 校验新建权限后选中模板以进入新建大屏流程。
 * @param item 选中的模板摘要
 */
function onUseTemplate(item: DashboardTemplateSummary): void {
  if (!canManage.value) {
    toast.warning('当前账号没有新建大屏的权限')
    return
  }
  picked.value = { id: item.id, name: item.name }
  void copySources.load()
  emit('close')
}

/**
 * 删除指定模板并在成功后刷新模板库列表。
 * @param item 待删除的模板摘要
 */
async function onDropTemplate(item: DashboardTemplateSummary): Promise<void> {
  if (await template.drop(item)) library.value?.reload()
}

/**
 * 向当前项目导入大屏并在成功后通知刷新及关闭弹窗。
 * @param choice 导入选项
 */
async function onImport(choice: ImportChoice): Promise<void> {
  const projectId = props.selectedProjectId
  if (projectId === null || !(await dashboard.runImport(projectId, choice))) {
    return
  }
  emit('changed', 'dashboards')
  emit('close')
}

/** 关闭创建后提示并跳转到新大屏预览页。 */
function onPreviewCreated(): void {
  const dashboardId = dashboard.created.value?.id
  dashboard.dismiss()
  if (dashboardId === undefined) return
  void router.push({ name: 'dashboard-view', params: { dashboardId } })
}
</script>

<template>
  <NewProjectDialog
    :open="isOpen('new-project')"
    :loading="project.busy.value"
    @update:open="onToggle"
    @submit="onNewProject"
  />

  <NewDashboardDialog
    :open="newDashboardOpen"
    :projects="projects"
    :current-project-id="selectedProjectId"
    :dashboards-by-project="byProject"
    :preset-template="picked"
    :loading="dashboard.busy.value"
    @update:open="onNewDashboardToggle"
    @submit="onNewDashboard"
  />

  <ProjectSettingsDialog
    :open="isOpen('project-settings')"
    :project="selectedProject"
    :can-update="canManage"
    :can-delete="canManage"
    :can-manage-theme="canEdit"
    :custom-themes="themes.items.value"
    :loading="project.busy.value"
    :theme-busy="themes.busy.value"
    @update:open="onToggle"
    @save="onSaveSettings"
    @request-delete="onDeleteProject"
    @create-theme="themes.add"
    @update-theme="themes.edit"
    @delete-theme="themes.drop"
  />

  <SaveAsTemplateDialog
    :open="isOpen('save-as-template')"
    :dashboard="target"
    :loading="template.busy.value"
    @update:open="onToggle"
    @submit="onSaveTemplate"
  />

  <TemplateLibraryDialog
    ref="library"
    :open="isOpen('template-library')"
    :can-delete="canManage"
    @update:open="onToggle"
    @use="onUseTemplate"
    @delete="onDropTemplate"
  />

  <ImportFilePicker
    :open="isOpen('import') && dashboard.payload.value === null"
    @update:open="onToggle"
    @pick="dashboard.pick"
  />

  <ImportDashboardDialog
    :open="isOpen('import') && dashboard.payload.value !== null"
    :payload="dashboard.payload.value"
    :project-name="selectedProject?.name ?? ''"
    :conflict="importConflict"
    :loading="dashboard.busy.value"
    :targets="importTargets"
    :targets-loading="loadingImportTargets"
    @update:open="onToggle"
    @choose-file="dashboard.clearPayload"
    @submit="onImport"
  />

  <ShareDashboardDialog
    :open="isOpen('share')"
    :dashboard="target"
    @update:open="onToggle"
    @updated="emit('changed', 'dashboards')"
  />

  <ValidateBindingsDialog
    :open="isOpen('validate')"
    :loading="dashboard.validating.value"
    :result="dashboard.validation.value"
    :dashboard-name="target?.name ?? ''"
    @update:open="onToggle"
  />

  <UnresolvedBindingsDialog
    :open="
      dashboard.unresolved.value.length > 0 ||
      (dashboard.created.value?.computedBindingWarnings?.length ?? 0) > 0
    "
    :computed-warnings="dashboard.created.value?.computedBindingWarnings"
    :count="dashboard.unresolved.value.length"
    :list="dashboard.unresolved.value"
    :dashboard-name="dashboard.created.value?.name ?? ''"
    @update:open="dashboard.dismiss"
    @preview="onPreviewCreated"
    @dismiss="dashboard.dismiss"
  />
</template>
