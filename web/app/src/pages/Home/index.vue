<script setup lang="ts">
/** @fileoverview 工作台页面，提供项目切换、大屏列表浏览、搜索分页及各类管理操作入口。 */
import {
  provide,
  defineAsyncComponent,
  watch,
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
} from 'vue'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtPagination,
  DtEmpty,
  DtPageState,
  DtSkeleton,
  useToast,
} from '@dt/ui'

import { updateProject } from '@/api/dashboard'
import { onDashboardThumbnailSaved } from '@/api/dashboardThumbnail'
import { AppShell } from '@/components/layout'
import PermGuard from '@/components/PermGuard.vue'
import PointBindingChoiceDialog from '@/features/dashboard/PointBindingChoiceDialog.vue'
import { describeError } from '@/composables/useAsyncList'
import { useAuthStore } from '@/stores/auth'
import DashboardCard from './components/DashboardCard.vue'
import DashboardGridEmpty from './components/DashboardGridEmpty.vue'
import ProjectSidebar from './components/ProjectSidebar.vue'
import { DASHBOARD_PAGE_SIZE } from './scripts/workbenchLoad'
import WorkbenchToolbar from './components/WorkbenchToolbar.vue'
import { CARD_IMAGE, createThumbnailCache } from './scripts/thumbnailCache'
import { useCardActions } from './scripts/useCardActions'
import { useWorkbench } from './scripts/useWorkbench'
import { useWorkbenchDialogs } from './scripts/useWorkbenchDialogs'

const WorkbenchDialogs = defineAsyncComponent(
  () => import('./components/WorkbenchDialogs.vue'),
)
const VIEW_CODES = [PERMISSION_CODES.dashboardView] // 查看权限码
const MANAGE_CODES = [PERMISSION_CODES.dashboardManage] // 管理权限码

const SKELETON_KEYS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const // 加载占位项标识

const CARD_STAGGER_MS = 45 // 卡片入场延迟步长（毫秒）
const MAX_STAGGERED_CARDS = 12 // 卡片入场延迟最大序号

// 大屏卡片网格布局样式
const GRID_CLASS =
  'grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(16rem,1fr))]'

const auth = useAuthStore()
const toast = useToast()
const images = createThumbnailCache()
provide(CARD_IMAGE, images.load)
watch(() => auth.user?.id, images.clear, { flush: 'sync' })
onBeforeUnmount(images.clear)
const dialogs = useWorkbenchDialogs()
const dialogsMounted = ref(false)
watch(
  () => dialogs.openName.value,
  (name) => {
    if (name !== null) dialogsMounted.value = true
  },
)

const {
  canView,
  projects,
  dashboards,
  dashboardTotal,
  selectedProject,
  selectedProjectId,
  search,
  page,
  goToPage,
  submitSearch,
  visibleDashboards,
  isLoading,
  error,
  load,
  reloadProjects,
  reloadDashboards,
  selectProject,
} = useWorkbench()
watch(selectedProjectId, images.cancelPending)

const thumbnailVersions = ref(new Map<string, number>())
const stopWatchingThumbnails = onDashboardThumbnailSaved((dashboardId) => {
  images.invalidate(dashboardId)
  const versions = thumbnailVersions.value
  versions.set(dashboardId, (versions.get(dashboardId) ?? 0) + 1)
})
onBeforeUnmount(stopWatchingThumbnails)

/** 大屏变更后重新加载项目与大屏列表。 */
async function reloadAfterDashboardsChanged(): Promise<void> {
  await reloadProjects()
  if (error.value === null) await reloadDashboards()
}

const cards = useCardActions(reloadAfterDashboardsChanged)

const paginated = computed(() => dashboardTotal.value > DASHBOARD_PAGE_SIZE)
const matches = computed(() =>
  paginated.value ? dashboardTotal.value : visibleDashboards.value.length,
)
const canManage = computed(() => auth.can(MANAGE_CODES))

/**
 * 更新大屏搜索关键词。
 * @param keyword 搜索关键词
 */
function onSearch(keyword: string): void {
  search.value = keyword
}

/**
 * 更新指定项目名称并刷新项目列表。
 * @param projectId 项目标识
 * @param name 新项目名称
 */
async function renameProject(projectId: string, name: string): Promise<void> {
  try {
    await updateProject(projectId, { name })
    toast.success('项目已重命名')
    await reloadProjects()
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

/**
 * 根据弹窗变更范围刷新工作台数据。
 * @param scope 变更影响范围
 */
function onDialogChanged(scope: 'projects' | 'dashboards'): void {
  void (scope === 'projects' ? load() : reloadAfterDashboardsChanged())
}

/**
 * 计算大屏卡片入场动画延迟时间。
 * @param index 卡片序号
 */
function cardDelay(index: number): string {
  return `${Math.min(index, MAX_STAGGERED_CARDS) * CARD_STAGGER_MS}ms`
}

onMounted(() => {
  void load()
})
</script>

<template>
  <AppShell
    title="工作台"
    subtitle="数字孪生 · 项目与大屏管理"
    :sidebar-visible="canView"
  >
    <template #sidebar>
      <ProjectSidebar
        v-if="canView"
        :projects="projects"
        :pending="isLoading && !projects.length"
        :failed="!!error && !projects.length"
        :selected-project-id="selectedProjectId"
        :can-manage="canManage"
        @select="selectProject"
        @create="dialogs.open('new-project')"
        @rename="renameProject"
      />
    </template>

    <template #actions>
      <div class="flex items-center gap-2">
        <PermGuard :codes="VIEW_CODES">
          <DtButton
            size="sm"
            variant="ghost"
            intent="neutral"
            icon="layers"
            aria-haspopup="dialog"
            :aria-expanded="dialogs.isOpen('template-library')"
            data-test="open-template-library"
            @click="dialogs.open('template-library')"
          >
            模板库
          </DtButton>
        </PermGuard>
      </div>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtEmpty
        v-if="!canView"
        icon="lock"
        title="当前账号没有大屏查看权限"
        hint="当前角色缺少项目与大屏查看权限。请通过左侧导航访问已授权的页面，或联系管理员申请权限。"
        data-test="no-view-permission"
      />

      <template v-else>
        <WorkbenchToolbar
          v-if="projects.length || (!error && !isLoading)"
          :project="selectedProject"
          :total="dashboardTotal"
          :listed="dashboards.length"
          :matches="matches"
          :page="page"
          :busy="isLoading"
          :failed="!!error"
          :search="search"
          @submit="submitSearch"
          @update:search="onSearch"
          @settings="dialogs.open('project-settings')"
          @import="dialogs.open('import')"
          @create="dialogs.open('new-dashboard')"
        />

        <div :key="page" class="min-h-0 flex-1 overflow-y-auto pr-1">
          <div v-if="isLoading" :class="GRID_CLASS" aria-busy="true">
            <DtSkeleton
              v-for="key in SKELETON_KEYS"
              :key="key"
              class="block h-48 w-full"
            />
          </div>

          <DtEmpty
            v-else-if="error === null && projects.length === 0"
            icon="folder"
            title="暂无项目"
            :hint="
              canManage
                ? '创建项目后可新建或导入大屏。'
                : '暂无可查看的项目，请联系管理员创建。'
            "
            data-test="no-projects"
          >
            <PermGuard :codes="MANAGE_CODES">
              <DtButton
                size="sm"
                icon="plus"
                data-test="empty-create-project"
                @click="dialogs.open('new-project')"
              >
                新建项目
              </DtButton>
            </PermGuard>
          </DtEmpty>

          <DtPageState v-else :error="error" :empty="false" @retry="load">
            <DashboardGridEmpty
              v-if="visibleDashboards.length === 0"
              :search="search"
              :can-manage="canManage"
              @create="dialogs.open('new-dashboard')"
              @import="dialogs.open('import')"
            />

            <div v-else :class="GRID_CLASS">
              <DashboardCard
                v-for="(item, index) in visibleDashboards"
                :key="(auth.user?.id ?? '') + item.id"
                class="dt-animate-rise-in"
                :style="{ animationDelay: cardDelay(index) }"
                :dashboard="item"
                :thumbnail-version="thumbnailVersions.get(item.id) ?? 0"
                :busy="cards.busyDashboardId.value === item.id"
                :busy-label="cards.busyLabel.value"
                @preview="cards.preview(item)"
                @edit="cards.edit(item)"
                @duplicate="cards.duplicate(item)"
                @rename="(name) => cards.rename(item, name)"
                @export="cards.exportOne(item)"
                @delete="cards.remove(item)"
                @share="dialogs.open('share', item)"
                @save-as-template="dialogs.open('save-as-template', item)"
                @validate="dialogs.open('validate', item)"
              />
            </div>
          </DtPageState>
        </div>
        <DtPagination
          v-if="!isLoading && !error && paginated"
          :page="page"
          :size="DASHBOARD_PAGE_SIZE"
          :size-options="[DASHBOARD_PAGE_SIZE]"
          :total="dashboardTotal"
          aria-label="大屏分页"
          @update:page="goToPage"
        />
      </template>
    </div>

    <PointBindingChoiceDialog
      :open="cards.transfer.value !== null"
      :operation="cards.transfer.value?.operation ?? 'export'"
      :dashboard-name="cards.transfer.value?.dashboard.name ?? ''"
      @update:open="cards.transfer.value = null"
      @submit="cards.confirmTransfer"
    />

    <WorkbenchDialogs
      v-if="dialogsMounted"
      :open-name="dialogs.openName.value"
      :target="dialogs.target.value"
      :projects="projects"
      :selected-project-id="selectedProjectId"
      :dashboards="dashboards"
      @close="dialogs.close"
      @changed="onDialogChanged"
      @select-project="selectProject"
    />
  </AppShell>
</template>
