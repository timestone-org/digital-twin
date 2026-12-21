<script setup lang="ts">
/** @fileoverview 大屏运行态页面，负责全屏等比展示大屏内容并订阅实时数据。 */
import { TABLE_EVIDENCE, type TableEvidence, getModule } from '@dt/modules'
import {
  NodeModal,
  NodeTree,
  buildNodeTree,
  mergeCardChrome,
  computeStageGeometry,
  type GetModuleManifest,
} from '@dt/runtime'
import { DtButton, DtEmpty, DtPageState, DtSpinner } from '@dt/ui'
import {
  provide,
  shallowRef,
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type CSSProperties,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'

import ReadingEvidenceDialog from './components/ReadingEvidenceDialog.vue'
import { fetchPointHistory } from '@/api/pointHistories'
import {
  installDashboardModules,
  installDashboardSeries,
  useDatasetSeriesEpochs,
  useSeriesEpoch,
} from '@/bootstrap/dashboard'
import { useDashboardDoc } from '@/composables/useDashboardDoc'
import { usePreviousPage } from '@/composables/usePreviousPage'
import { useDashboardPlayback } from '@/features/dashboard/useDashboardPlayback'
import { useDashboardTheme } from '@/features/dashboard/useDashboardTheme'
import RealtimeOfflineNotice from '@/components/RealtimeOfflineNotice.vue'
import { useRealtimeChannel } from '@/composables/useRealtimeChannel'
import { dashboardTopic } from '@/runtime/pointFrames'
import { fetchDatasetSeries } from '@/runtime/seriesReader'
import { useEmbedContext } from '@/features/embed/context'

const CHROME_IDLE_MS = 2400 // 返回入口自动隐藏等待时间（毫秒）

const route = useRoute()
const router = useRouter()
const previous = usePreviousPage(router)
const embed = useEmbedContext()

installDashboardModules()

/**
 * 获取指定模块类型的清单定义。
 * @param moduleType 模块类型标识
 */
const getManifest: GetModuleManifest = (moduleType: string) =>
  getModule(moduleType)

const file = useDashboardDoc()

const channel = useRealtimeChannel()

const { nodes, displayedHandle, readyHandle, interaction, values } =
  useDashboardPlayback(
    file,
    {
      requested: dashboardId,
      handleOf: (current) => current.id,
      push: (target) =>
        router.push({
          name: 'dashboard-view',
          params: { dashboardId: target },
        }),
      replace: (target) =>
        router.replace({
          name: 'dashboard-view',
          params: { dashboardId: target },
        }),
    },
    {
      channel,
      topic: dashboardTopic,
      fetchHistory: fetchPointHistory,
      fetchDatasetSeries,
    },
  )

const hasDatasetBindings = computed(() =>
  nodes.value.some((node) =>
    node.bindings.some((binding) => binding.sourceKind === 'dataset'),
  ),
)

installDashboardSeries({
  readPoint: values.read,
  readBinding: values.readBinding,
  connectionState: () => channel.connectionState.value,
  seriesEpoch: useSeriesEpoch(),
  datasetEpoch: useDatasetSeriesEpochs(channel, () =>
    readyHandle.value === '' || !hasDatasetBindings.value
      ? null
      : dashboardTopic(readyHandle.value),
  ),
})

provide(
  'dt.moduleLoading',
  (type: string) => getManifest(type)?.loadingTitle ?? '',
)
const selected = shallowRef<TableEvidence | null>(null)
/** 关闭读数依据弹窗并清除选中态。 */
function closeEvidence() {
  selected.value?.clear()
  selected.value = null
}
if (!embed.isEmbedded.value)
  provide(TABLE_EVIDENCE, (row: TableEvidence) => {
    selected.value = row
  })
const rowBindings = computed(
  () =>
    nodes.value.find((n) => n.id === selected.value?.nodeId)?.bindings ?? [],
)
watch([displayedHandle, interaction.activeModal], closeEvidence)
const tree = computed(() => buildNodeTree(nodes.value, getManifest))

const cardChrome = computed(() =>
  mergeCardChrome(file.dashboard.value?.chromeJson.card, null),
)

const design = computed(() => ({
  width: file.dashboard.value?.designWidth ?? 0,
  height: file.dashboard.value?.designHeight ?? 0,
}))

const viewport = ref({ width: 0, height: 0 })
const stage = computed(() => computeStageGeometry(viewport.value, design.value))

const stageStyle = computed<CSSProperties>(() => ({
  width: `${design.value.width}px`,
  height: `${design.value.height}px`,
  transform: `translate(${stage.value.offsetX}px, ${stage.value.offsetY}px) scale(${stage.value.scale})`,
  transformOrigin: 'top left',
}))

const backStyle = computed<CSSProperties>(() => ({
  '--dt-dashboard-scale': stage.value.scale,
  '--dt-dashboard-letterbox-y': `${stage.value.offsetY}px`,
}))

const host = ref<HTMLElement | null>(null)
useDashboardTheme(host, () => file.dashboard.value?.themeJson)
let observer: ResizeObserver | null = null

const chromeVisible = ref(true)
let idleTimer: ReturnType<typeof setTimeout> | null = null

/** 显示返回入口并重置自动隐藏计时。 */
function keepChromeAwake(): void {
  chromeVisible.value = true
  if (idleTimer !== null) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    chromeVisible.value = false
  }, CHROME_IDLE_MS)
}

/** 读取当前路由中的大屏标识。 */
function dashboardId(): string {
  const raw = route.params.dashboardId
  if (Array.isArray(raw)) return raw[0] ?? ''
  return raw ?? ''
}

/** 返回上一页，无历史记录时回到工作台。 */
function back(): void {
  if (previous.value !== null) {
    router.back()
    return
  }
  void router.replace('/')
}

watch(
  () => dashboardId(),
  (id) => {
    if (id !== '') void file.load(id)
  },
  { immediate: true },
)

onMounted(() => {
  observer = new ResizeObserver((entries) => {
    const box = entries[0]?.contentRect
    if (box) viewport.value = { width: box.width, height: box.height }
  })
  if (host.value) observer.observe(host.value)
  keepChromeAwake()
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  if (idleTimer !== null) clearTimeout(idleTimer)
  file.dispose()
})
</script>

<template>
  <div
    ref="host"
    class="relative h-screen w-screen overflow-hidden bg-surface-base text-text-primary"
    @mousemove="keepChromeAwake"
  >
    <div
      v-if="file.dashboard.value === null"
      class="flex h-full items-center justify-center"
    >
      <span
        v-if="file.loading.value"
        role="status"
        class="text-sm text-text-secondary"
        >正在打开大屏…</span
      >
      <DtPageState
        :loading="file.loading.value"
        :error="file.error.value"
        :empty="false"
        @retry="file.load(dashboardId())"
      />
    </div>

    <div
      v-else
      class="dt-dashboard-stage"
      data-test="dashboard-stage"
      :style="stageStyle"
    >
      <NodeTree
        :key="displayedHandle"
        :nodes="tree.roots"
        :design="design"
        :get-manifest="getManifest"
        :card-chrome="cardChrome"
      />
      <NodeModal
        v-if="interaction.activeModal.value"
        :nodes="nodes"
        :root-id="interaction.activeModal.value.nodeId"
        :title="interaction.activeModal.value.title"
        :design="design"
        :get-manifest="getManifest"
        :card-chrome="cardChrome"
        @close="interaction.closeModal"
      />
    </div>

    <div
      v-if="file.dashboard.value !== null && nodes.length === 0"
      data-test="dashboard-empty"
      class="absolute inset-0 flex items-center justify-center"
    >
      <DtEmpty
        icon="layout-grid"
        title="当前大屏暂无内容"
        hint="请在编辑器中添加模块并保存。"
      />
    </div>

    <div
      v-if="file.loading.value && file.dashboard.value !== null"
      data-test="dashboard-switching"
      class="absolute right-4 top-4 flex items-center gap-2 rounded-md bg-surface-raised/80 px-3 py-1.5 text-xs text-text-secondary"
      role="status"
    >
      <DtSpinner :size="14" label="" />
      正在切换大屏…
    </div>

    <RealtimeOfflineNotice />
    <ReadingEvidenceDialog
      v-if="selected && !embed.isEmbedded.value"
      :row="selected"
      :bindings="rowBindings"
      :read="values.read"
      @close="closeEvidence"
    />

    <div
      v-if="!embed.isEmbedded.value"
      class="dashboard-back absolute left-4 top-4 transition-opacity duration-300 focus-within:opacity-100"
      :class="chromeVisible ? 'opacity-100' : 'pointer-events-none opacity-0'"
      :style="backStyle"
    >
      <DtButton size="sm" variant="soft" icon="chevron-left" @click="back">
        {{ previous === null ? '返回工作台' : '返回上一页' }}
      </DtButton>
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-dashboard-stage:has(:deep([data-dashboard-control-corner='top-left']))
  ~ .dashboard-back {
  left: 50%;
  transform: translateX(-50%);
}
.dt-dashboard-stage:has(:deep(.twin-scene__controls--bottom))
  ~ .dashboard-back {
  top: auto;
  bottom: calc(
    var(--dt-dashboard-letterbox-y) + 4.5rem * max(1, var(--dt-dashboard-scale))
  );
  left: 50%;
  transform: translateX(-50%);
}
</style>
