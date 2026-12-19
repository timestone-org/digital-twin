<script setup lang="ts">
/**
 * @fileoverview 公开大屏：拿链接就能看，不需要登录。
 *
 * 实时值与联动都跑（ADR-0021）：
 * - 实时点位取数走 WS，凭据是公开令牌，订的是它换来的**别名**主题——
 *   真主题（`dashboard:{id}`）一个字都不出门（ADR-0014）。
 * - 联动引擎照装，跨屏跳转的句柄在服务端已经改写成目标屏的公开令牌；
 *   跳不到的规则压根不下发，所以这里不必再判「目标存不存在」。
 *
 * ⚠ 右下角那条状态必须一直在，且必须说实话：通道连着就说「实时」，没连上就
 * 说「静态快照 + 数据截止」。一个看起来在跑、实际停在某一刻的大屏，比一个明说
 * 自己是快照的大屏危险得多（runtime-resilience「返回陈旧数据必须标注为陈旧」）。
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

function publicToken(): string {
  const raw = route.params.publicToken
  if (Array.isArray(raw)) return raw[0] ?? ''
  return raw ?? ''
}

// 匿名页同样要自己装配模块：直连本路由时没有任何别的页面替它注册过，
// 不装的话每一格都是「未知模块类型」，且没有报错
installDashboardModules()

// ⚠ 必须在装取数之前先把凭据交给通道：`useRealtimeChannel()` 一被调用就去连，
// 而凭据在那一刻定死。晚一步就是一条没有凭据、于是根本没建立的连接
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
// 这张屏到底有没有实时绑定。⚠ 没有的话不许说「实时」：通道连着与画面上的
// 数字是活的，是两件事
const hasLiveBindings = computed(() => boundPointKeys(nodes.value).length > 0)
const hasDatasetBindings = computed(() =>
  nodes.value.some((node) =>
    node.bindings.some((binding) => binding.sourceKind === 'dataset'),
  ),
)
const tree = computed(() => buildNodeTree(nodes.value, getManifest))

// 大屏级卡片外观缺省；模块级覆盖由渲染宿主自己读 config.__cardStyle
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
  // ⚠ 右下角公开状态条是 viewport 坐标固定定位，舞台按 stage.scale 缩放，需折算回舞台像素避免 720p 重叠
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

/**
 * 右下角那条状态。⚠ 各档分开说，别合并：合并之后总有一档在说谎。
 * 「实时」= 有实时绑定且通道连着；「已断开」= 收到过实时值但通道断了
 * （数值停在断开前，详情由角标那条讲）；「静态快照」= 画面就是文档里的那份。
 */
function describeStatus(): string {
  if (readyHandle.value === '') return '正在等候目标大屏文档'
  if (hasLiveBindings.value) {
    if (channel.isConnected.value) return '实时数据'
    if (values.sampleCount.value > 0) return '实时数据 · 已断开'
  }
  if (hasDatasetBindings.value) return '台账数据 · 每分钟更新'
  const at = doc.dashboard.value?.updatedAt
  return `静态快照 · 数据截止 ${at === undefined ? '未知' : formatDateTime(at)}`
}

const status = computed(describeStatus)

const RECHECK_AFTER_ABNORMAL_CLOSES = 3

// 连续异常关闭或每次 4003 拒绝都由匿名读面确认发布状态，临时故障保留旧画面。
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

async function recheckPublication(token: string): Promise<void> {
  if ((await doc.recheck(token)) && token === publicToken())
    closeRealtimeChannel()
}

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
  // ⚠ 离开公开页必须把通道连同票据一起收掉：留着的话回到登录态之后，
  // 下一次握手仍会报公开那条子协议，而那条连接看什么都被拒
  closeRealtimeChannel()
})
</script>

<template>
  <div
    ref="host"
    class="relative h-screen w-screen overflow-hidden bg-surface-base text-text-primary"
  >
    <!-- ⚠ 整屏的加载/错误态只留给「手上一张都没有」：跳转时把画面整片换掉，
         墙上每跳一次先白一下（`DashboardView` 同口径） -->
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

      <!-- 换屏期间上一屏留在原地，所以必须说出来 -->
      <div
        v-if="doc.loading.value"
        data-test="public-switching"
        class="absolute right-4 top-4 flex items-center gap-2 rounded-md bg-surface-raised/80 px-3 py-1.5 text-xs text-text-secondary"
        role="status"
      >
        <DtSpinner :size="14" label="" />
        正在切换大屏…
      </div>

      <!-- 见文件头：这条不许摘 -->
      <p
        data-test="public-status"
        class="pointer-events-none absolute bottom-3 right-4 m-0 rounded-sm bg-surface-overlay/70 px-2 py-1 text-2xs text-text-disabled backdrop-blur-sm"
      >
        {{ status }}
      </p>
    </template>

    <!-- ⚠ 摆在别的角标之外：这条是故障告知，不是装饰。
         ⚠ 只在这张屏真有实时绑定时才摆：一张纯静态的公开屏上报「通道断了」，
         报的是一件与画面无关的事，看的人下次就不会再信它 -->
    <RealtimeOfflineNotice v-if="readyHandle && hasLiveBindings" />
  </div>
</template>
