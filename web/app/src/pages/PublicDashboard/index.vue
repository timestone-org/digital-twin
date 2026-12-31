<script setup lang="ts">
/**
 * @fileoverview 匿名公开大屏页面，按公开令牌展示大屏内容、实时数据、联动与状态提示。
 */
import { getModule } from '@dt/modules'
import {
  NodeModal,
  NodeTree,
  buildNodeTree,
  mergeCardChrome,
  computeStageGeometry,
  type GetModuleManifest,
} from '@dt/runtime'
import { DtEmpty, DtPageState, DtSpinner } from '@dt/ui'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type CSSProperties,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { installDashboardModules } from '@/bootstrap/dashboard'
import { readPublicDatasetLatest } from '@/api/publicDatasetLatest'
import RealtimeOfflineNotice from '@/components/RealtimeOfflineNotice.vue'
import {
  closeRealtimeChannel,
  usePublicRealtimeChannel,
} from '@/composables/useRealtimeChannel'
import { boundPointKeys } from '@/features/dashboard/editorDoc'
import { useDashboardPlayback } from '@/features/dashboard/useDashboardPlayback'
import { useDashboardTheme } from '@/features/dashboard/useDashboardTheme'
import { publicTopic } from '@/runtime/pointFrames'
import { formatDateTime } from '@/utils/datetime'

import { usePublicDashboardDoc } from './scripts/usePublicDashboardDoc'

const route = useRoute()
const router = useRouter()

/** 读取当前路由中的公开令牌参数。 */
function publicToken(): string {
  const raw = route.params.publicToken
  if (Array.isArray(raw)) return raw[0] ?? ''
  return raw ?? ''
}

installDashboardModules()

const channel = usePublicRealtimeChannel(publicToken())

const getManifest: GetModuleManifest = getModule
const doc = usePublicDashboardDoc()
watch(
  publicToken,
  (token) => {
    if (token === '') return
    usePublicRealtimeChannel(token)
    void doc.load(token)
  },
  { immediate: true },
)

const { nodes, displayedHandle, readyHandle, interaction, values } =
  useDashboardPlayback(
    doc,
    {
      requested: publicToken,
      handleOf: (current) => current.publicToken,
      push: (target) =>
        router.push({
          name: 'public-dashboard',
          params: { publicToken: target },
        }),
      replace: (target) =>
        router.replace({
          name: 'public-dashboard',
          params: { publicToken: target },
        }),
    },
    { channel, topic: publicTopic, readLatest: readPublicDatasetLatest },
  )
const hasLiveBindings = computed(() => boundPointKeys(nodes.value).length > 0)
const hasDatasetBindings = computed(() =>
  nodes.value.some((node) =>
    node.bindings.some((binding) => binding.sourceKind === 'dataset'),
  ),
)
const tree = computed(() => buildNodeTree(nodes.value, getManifest))

const cardChrome = computed(() =>
  mergeCardChrome(doc.dashboard.value?.chromeJson.card, null),
)

const design = computed(() => ({
  width: doc.dashboard.value?.designWidth ?? 0,
  height: doc.dashboard.value?.designHeight ?? 0,
}))

const viewport = ref({ width: 0, height: 0 })
const stage = computed(() => computeStageGeometry(viewport.value, design.value))

const stageStyle = computed<CSSProperties>(() => {
  const scale = Math.max(stage.value.scale, 0.25)
  const safeBottomPx = Math.max(
    12,
    Math.ceil((48 - stage.value.offsetY) / scale),
  )
  return {
    width: `${design.value.width}px`,
    height: `${design.value.height}px`,
    transform: `translate(${stage.value.offsetX}px, ${stage.value.offsetY}px) scale(${stage.value.scale})`,
    transformOrigin: 'top left',
    '--twin-public-bottom-inset': `${safeBottomPx}px`,
  }
})

const host = ref<HTMLElement | null>(null)
useDashboardTheme(host, () => doc.dashboard.value?.themeJson)
let observer: ResizeObserver | null = null

/** 生成公开大屏右下角的数据状态说明。 */
function describeStatus(): string {
  if (readyHandle.value === '') return '正在等候目标大屏文档'
  if (hasLiveBindings.value) {
    if (channel.isConnected.value) return '实时数据'
    if (values.sampleCount.value > 0) return '实时数据 · 已断开'
  }
  if (hasDatasetBindings.value) {
    return values.hasDatasetLivePush.value
      ? '台账数据 · 实时推送'
      : '台账数据 · 每分钟更新'
  }
  const at = doc.dashboard.value?.updatedAt
  return `静态快照 · 数据截止 ${at === undefined ? '未知' : formatDateTime(at)}`
}

const status = computed(describeStatus)

const RECHECK_AFTER_ABNORMAL_CLOSES = 3 // 触发发布状态复核的连续异常关闭阈值

watch(
  [
    channel.isRejected,
    () => channel.rejectedCount?.value ?? 0,
    channel.publicAbnormalCloses,
  ],
  (
    [isRejected, rejectedCount, abnormalCloses],
    [wasRejected, previousRejectedCount],
  ) => {
    if (
      (isRejected && !wasRejected) ||
      rejectedCount > (previousRejectedCount ?? 0) ||
      abnormalCloses >= RECHECK_AFTER_ABNORMAL_CLOSES
    ) {
      void recheckPublication(publicToken())
    }
  },
)

/**
 * 复核指定公开令牌的发布状态，已撤回时关闭实时通道。
 * @param token 公开令牌
 */
async function recheckPublication(token: string): Promise<void> {
  if ((await doc.recheck(token)) && token === publicToken())
    closeRealtimeChannel()
}

/** 按当前公开令牌重新建立连接并加载文档。 */
function retryLoad(): void {
  const token = publicToken()
  if (token === '') return
  usePublicRealtimeChannel(token)
  void doc.load(token)
}

onMounted(() => {
  observer = new ResizeObserver((entries) => {
    const box = entries[0]?.contentRect
    if (box) viewport.value = { width: box.width, height: box.height }
  })
  if (host.value) observer.observe(host.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  doc.dispose()
  closeRealtimeChannel()
})
</script>

<template>
  <div
    ref="host"
    class="relative h-screen w-screen overflow-hidden bg-surface-base text-text-primary"
  >
    <div
      v-if="doc.dashboard.value === null"
      class="flex h-full items-center justify-center"
    >
      <DtPageState
        :loading="doc.loading.value"
        :error="doc.error.value"
        :empty="false"
        @retry="retryLoad"
      />
    </div>

    <template v-else>
      <div
        class="dt-dashboard-stage"
        data-test="public-stage"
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

      <DtEmpty
        v-if="nodes.length === 0"
        class="pointer-events-none absolute inset-0"
        icon="layout-grid"
        title="当前大屏暂无内容"
      />

      <div
        v-if="doc.loading.value"
        data-test="public-switching"
        class="absolute right-4 top-4 flex items-center gap-2 rounded-md bg-surface-raised/80 px-3 py-1.5 text-xs text-text-secondary"
        role="status"
      >
        <DtSpinner :size="14" label="" />
        正在切换大屏…
      </div>

      <p
        data-test="public-status"
        class="pointer-events-none absolute bottom-3 right-4 m-0 rounded-sm bg-surface-overlay/70 px-2 py-1 text-2xs text-text-disabled backdrop-blur-sm"
      >
        {{ status }}
      </p>
    </template>

    <RealtimeOfflineNotice v-if="readyHandle && hasLiveBindings" />
  </div>
</template>
