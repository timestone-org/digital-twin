<script setup lang="ts">
/** @fileoverview 开关机事件管理页面，提供事件类型切换、房间筛选、批次抽取、人工排除、预测补全与曲线查看功能。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type {
  AcDataset,
  AcUnit,
  DtSegmentedOption,
  ShutdownEpisode,
  StartupEpisode,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtNotice,
  DtResizableLayout,
  useConfirm,
  useToast,
} from '@dt/ui'

import * as hvac from '@/api/hvac'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell, PageWarning } from '@/components/layout'
import { describeError } from '@/composables/useAsyncList'
import { useBusyPolling } from '@/composables/useBusyPolling'
import { useCursorPages } from '@/composables/useCursorPages'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  PARTIAL_WORKSHOPS_HINT,
  useLocationPicker,
} from '@/features/hvac/useLocationPicker'
import { usePredictionBackfill } from '@/features/hvac/usePredictionBackfill'
import BatchStatusStrip from './components/BatchStatusStrip.vue'
import CoverageSidebar from './components/CoverageSidebar.vue'
import EpisodeCurveDialog from './components/EpisodeCurveDialog.vue'
import EpisodeTable from './components/EpisodeTable.vue'
import ExclusionDialog from './components/ExclusionDialog.vue'
import ShutdownEpisodeTable from './components/ShutdownEpisodeTable.vue'
import StartupFilters from './components/StartupFilters.vue'
import {
  toShutdownEpisodeRows,
  type EventKind,
  type ShutdownEpisodeRow,
} from './scripts/shutdownView'
import {
  EPISODE_PAGE_SIZE,
  describeRebuild,
  rebuildRangeProblem,
  toEpisodeRows,
  type EpisodeRow,
} from './scripts/startupView'
import { useEpisodeCurve } from './scripts/useEpisodeCurve'
import { useStartupBatches } from './scripts/useStartupBatches'

type ActiveRow = EpisodeRow | ShutdownEpisodeRow

const route = useRoute()
const router = useRouter()
const toast = useToast()
const confirm = useConfirm()
const picker = useLocationPicker('全部', { allowAllWorkshops: true })
const units = useRacedFetch()
const curve = useEpisodeCurve()

const eventKind = ref<EventKind>(
  route.query.tab === 'shutdown' ? 'shutdown' : 'startup',
)
const isShutdown = computed(() => eventKind.value === 'shutdown')
const eventLabel = computed(() => (isShutdown.value ? '关机事件' : '开机事件'))

const roomUnits = ref<AcUnit[]>([])
const episodeSize = ref(EPISODE_PAGE_SIZE)
const outcome = ref('')
const combination = ref('')
const excluding = ref<ActiveRow | null>(null)
const inspecting = ref<ActiveRow | null>(null)
const serial = ref('')
const busy = ref(false)
const actionError = ref<string | null>(null)
const rebuildFrom = ref('')
const rebuildTo = ref('')

const batches = useStartupBatches(
  () => picker.roomId.value,
  () => eventKind.value,
)
const backfill = usePredictionBackfill(() => picker.roomId.value, {
  kind: () => eventKind.value,
  onCompleted: () => {
    void activePages().refresh()
  },
})

const BATCH_POLL_MS = 5000 // 抽取进行中的进度轮询间隔（毫秒）
const batchPolling = useBusyPolling(() => batches.load(), BATCH_POLL_MS)

const startupPages = useCursorPages<StartupEpisode, string>(
  (after) =>
    hvac.listStartupEpisodes(picker.roomId.value, {
      limit: episodeSize.value,
      outcome: outcome.value || undefined,
      running_set: combination.value || undefined,
      ...(after === null ? {} : { after }),
    }),
  describeError,
)
const shutdownPages = useCursorPages<ShutdownEpisode, string>(
  (after) =>
    hvac.listShutdownEpisodes(picker.roomId.value, {
      limit: episodeSize.value,
      outcome: outcome.value || undefined,
      running_set: combination.value || undefined,
      ...(after === null ? {} : { after }),
    }),
  describeError,
)

function activePages() {
  return isShutdown.value ? shutdownPages : startupPages
}

const roomOptions = computed(() => {
  const showWorkshop =
    picker.workshopId.value === '' && picker.workshops.value.length > 1
  return picker.rooms.value
    .filter((room) => room.ac_unit_count > 0)
    .map((room) => ({
      value: room.id,
      label: showWorkshop ? `${room.workshop.name} · ${room.name}` : room.name,
    }))
})
const startupRows = computed(() => toEpisodeRows(startupPages.items.value))
const shutdownRows = computed(() =>
  toShutdownEpisodeRows(shutdownPages.items.value),
)
const datasets = ref<AcDataset[]>([])
const metrics = computed(() => datasets.value.flatMap((item) => item.metrics))

/** 可用于下钻绘制曲线的运行组合空调选项。 */
const curveOptions = computed<DtSegmentedOption[]>(() => {
  const known = new Set(roomUnits.value.map((unit) => unit.serial))
  return (inspecting.value?.episode.running_set ?? [])
    .filter((item) => known.has(item))
    .map((item) => ({ value: item, label: item }))
})

/** 刷新当前房间的批次、事件列表、补全状态与空调清单。 */
function reloadForRoom(): void {
  if (picker.roomId.value === '') return
  void batches.load()
  void activePages().reload()
  void loadUnits()
  void backfill.load()
}

/** 关闭当前打开的排除与曲线弹窗并重置临时状态。 */
function closeDialogs(): void {
  excluding.value = null
  actionError.value = null
  inspecting.value = null
  curve.reset()
}

/**
 * 切换开关机事件视图并重置当前筛选条件。
 * @param next 目标事件类型
 */
function switchKind(next: EventKind): void {
  if (next === eventKind.value) return
  eventKind.value = next
  outcome.value = ''
  combination.value = ''
  const nextQuery = {
    ...route.query,
    tab: next === 'shutdown' ? 'shutdown' : undefined,
  }
  void router.replace({ query: nextQuery })
}

/** 加载当前房间的空调台账列表。 */
async function loadUnits(): Promise<void> {
  const room = picker.roomId.value
  await units.run(
    (signal) => hvac.listAcUnits({ room_id: room, size: 200 }, signal),
    {
      ok: (page) => (roomUnits.value = page.items),
      fail: () => (roomUnits.value = []),
      settled: () => undefined,
    },
  )
}

/**
 * 打开人工排除弹窗并清除历史错误提示。
 * @param row 待排除的事件行
 */
function openExclude(row: ActiveRow): void {
  actionError.value = null
  excluding.value = row
}

/** 关闭人工排除弹窗并清除错误提示。 */
function closeExclude(): void {
  excluding.value = null
  actionError.value = null
}

/** 加载当前选中事件与空调的温湿度过程曲线。 */
function loadCurve(): void {
  const row = inspecting.value
  const unit = roomUnits.value.find((item) => item.serial === serial.value)
  if (row === null || unit === undefined) return
  void curve.load(unit.id, row.episode, metrics.value)
}

/**
 * 打开指定开关机事件的曲线弹窗并选定默认空调。
 * @param row 待查看曲线的事件行
 */
function onInspect(row: ActiveRow): void {
  inspecting.value = row
  curve.reset()
  const known = new Set(roomUnits.value.map((item) => item.serial))
  const next = row.episode.running_set.find((item) => known.has(item)) ?? ''
  if (serial.value === next) loadCurve()
  else serial.value = next
}

/**
 * 提交人工排除原因并刷新当前页事件列表。
 * @param reason 人工排除原因
 */
async function submitExclusion(reason: string): Promise<void> {
  const row = excluding.value
  if (row === null) return
  busy.value = true
  actionError.value = null
  try {
    const put = isShutdown.value
      ? hvac.putShutdownExclusion
      : hvac.putStartupExclusion
    await put(picker.roomId.value, row.id, reason)
    excluding.value = null
    toast.success('已从训练样本中排除，事件记录仍保留在列表中。')
    await activePages().refresh()
  } catch (caught) {
    actionError.value = describeError(caught)
  } finally {
    busy.value = false
  }
}

/**
 * 确认并撤销指定开关机事件的人工排除状态。
 * @param row 待撤销排除的事件行
 */
async function restore(row: ActiveRow): Promise<void> {
  const confirmed = await confirm.ask({
    title: '撤销排除',
    message: `撤销排除后，${row.started} 的${eventLabel.value}将重新计入训练数据，原排除原因将被删除。`,
    confirmText: '撤销排除',
    danger: true,
  })
  if (!confirmed) return
  try {
    const remove = isShutdown.value
      ? hvac.deleteShutdownExclusion
      : hvac.deleteStartupExclusion
    await remove(picker.roomId.value, row.id)
    toast.success('已撤销排除')
    await activePages().refresh()
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

/** 确认抽取范围并触发开关机事件重新抽取。 */
async function onRebuild(): Promise<void> {
  const range = { from: rebuildFrom.value, to: rebuildTo.value }
  if (rebuildRangeProblem(range) !== null) return
  const confirmed = await confirm.ask({
    title: `开始抽取${eventLabel.value}`,
    message: describeRebuild(range, batches.sourceRange.value),
    confirmText: '开始抽取',
  })
  if (!confirmed) return
  const started = await batches.rebuild({
    ...(range.from === '' ? {} : { window_start: range.from }),
    ...(range.to === '' ? {} : { window_end: range.to }),
  })
  if (started === null) return
  toast.success(
    started.is_clamped
      ? '已排队抽取，区间已按数据源实际范围收窄'
      : '已排队抽取，完成前仍看上一批数据',
  )
}

const hasAutoSelectedRoom = ref(false)
watch(
  roomOptions,
  (options) => {
    if (hasAutoSelectedRoom.value || picker.roomId.value !== '') return
    const first = options[0]
    if (first === undefined) return
    hasAutoSelectedRoom.value = true
    picker.roomId.value = first.value
  },
  { immediate: true },
)

async function onBackfill(): Promise<void> {
  const label = isShutdown.value ? '关机' : '开机'
  const confirmed = await confirm.ask({
    title: '补全历史预测',
    message: `将使用房间当前生效的${label}模型，仅为尚无预测时长的历史${label}事件补全预测值；已有真实记录不会被覆盖。`,
    confirmText: '开始补全',
  })
  if (!confirmed) return
  await backfill.trigger(false)
}

watch(
  () => route.query.tab,
  (tab) => {
    const target: EventKind = tab === 'shutdown' ? 'shutdown' : 'startup'
    if (target !== eventKind.value) {
      eventKind.value = target
      outcome.value = ''
      combination.value = ''
    }
  },
)

watch(eventKind, () => {
  closeDialogs()
  if (picker.roomId.value === '') return
  void batches.load()
  void activePages().reload()
  void backfill.load()
})
watch(
  () => picker.roomId.value,
  () => {
    closeDialogs()
    const hadFilter = combination.value !== ''
    combination.value = ''
    if (!hadFilter) {
      reloadForRoom()
      return
    }
    if (picker.roomId.value === '') return
    void batches.load()
    void loadUnits()
    void backfill.load()
  },
)

watch([outcome, combination, episodeSize], () => {
  if (picker.roomId.value !== '') void activePages().reload()
})
watch(serial, loadCurve)

watch(
  () => batches.isRunning.value,
  (running, was) => {
    batchPolling.sync(running)
    if (was && !running) void activePages().refresh()
  },
)

onMounted(() => {
  void picker.loadWorkshops()
  void hvac
    .listAcDatasets()
    .then((found) => (datasets.value = found))
    .catch(() => undefined)
})

onBeforeUnmount(() => {
  units.cancel()
})
</script>

<template>
  <AppShell
    title="开关机事件"
    :subtitle="
      isShutdown
        ? '每一次从运行切至全停并追踪首次失标的过程，供人工核对与关机建模'
        : '每一次从全停到达标的过程，供人工核对与开机建模'
    "
  >
    <div class="flex h-full min-h-0 flex-col gap-3">
      <StartupFilters
        :event-kind="eventKind"
        :workshop-id="picker.workshopId.value"
        :workshop-options="picker.workshopOptions.value"
        :room-id="picker.roomId.value"
        :room-options="roomOptions"
        :outcome="outcome"
        :combination="combination"
        :coverage="batches.coverage.value"
        @update:event-kind="switchKind"
        @update:workshop-id="picker.select($event)"
        @update:room-id="picker.roomId.value = $event"
        @update:outcome="outcome = $event"
        @update:combination="combination = $event"
      />

      <DtNotice v-if="picker.error.value" intent="danger">
        {{ picker.error.value }}
      </DtNotice>
      <PageWarning
        v-if="picker.isWorkshopListPartial.value"
        title="车间列表不完整"
        :message="PARTIAL_WORKSHOPS_HINT"
      />
      <DtNotice
        v-if="picker.roomId.value === '' && !picker.error.value"
        intent="info"
      >
        {{ eventLabel }}是房间级的。请选择房间查看{{
          eventLabel
        }}记录，也可以先按车间筛选。
      </DtNotice>

      <template v-else-if="picker.roomId.value !== ''">
        <BatchStatusStrip
          :event-kind="eventKind"
          :batch="batches.current.value"
          :loading="batches.loading.value"
          :is-stale="batches.isStale.value"
          :rebuilding="batches.rebuilding.value"
          :backfill="{
            job: backfill.latest.value,
            submitting: backfill.submitting.value,
          }"
          :from="rebuildFrom"
          :to="rebuildTo"
          :source-range="batches.sourceRange.value"
          :source-checks="batches.sourceChecks.value"
          @retry="batches.load()"
          @rebuild="onRebuild"
          @backfill="onBackfill"
          @update:from="rebuildFrom = $event"
          @update:to="rebuildTo = $event"
        />
        <DtNotice v-if="batches.error.value" intent="danger">
          {{ batches.error.value }}
          <DtButton size="sm" variant="ghost" @click="batches.load()">
            重试
          </DtButton>
        </DtNotice>

        <DtResizableLayout
          class="min-h-0 flex-1"
          :panes="[
            { id: 'coverage', label: '组合覆盖', size: 1, minSize: 220 },
            { id: 'episodes', label: eventLabel, size: 3, minSize: 320 },
          ]"
          :stack-at="900"
          storage-key="dt.hvac-startups.layout"
        >
          <template #coverage>
            <CoverageSidebar
              :items="batches.coverage.value"
              :selected="combination"
              :loading="batches.loading.value"
              @select="combination = $event"
            />
          </template>
          <template #episodes>
            <ShutdownEpisodeTable
              v-if="isShutdown"
              :rows="shutdownRows"
              :loading="shutdownPages.loading.value"
              :page="shutdownPages.pageNumber.value"
              :size="episodeSize"
              :has-next="shutdownPages.hasNext.value"
              :error="shutdownPages.problem.value"
              @update:page="shutdownPages.goToPage"
              @update:size="episodeSize = $event"
              @retry="shutdownPages.reload"
              @inspect="onInspect"
              @exclude="openExclude"
              @restore="restore"
            />
            <EpisodeTable
              v-else
              :rows="startupRows"
              :loading="startupPages.loading.value"
              :page="startupPages.pageNumber.value"
              :size="episodeSize"
              :has-next="startupPages.hasNext.value"
              :error="startupPages.problem.value"
              @update:page="startupPages.goToPage"
              @update:size="episodeSize = $event"
              @retry="startupPages.reload"
              @inspect="onInspect"
              @exclude="openExclude"
              @restore="restore"
            />
          </template>
        </DtResizableLayout>
      </template>
    </div>

    <PermGuard :codes="[PERMISSION_CODES.acManage]">
      <ExclusionDialog
        :event-kind="eventKind"
        :model-value="excluding !== null"
        :started-at="excluding?.started ?? ''"
        :busy="busy"
        :error="actionError"
        @update:model-value="closeExclude"
        @submit="submitExclusion"
      />
    </PermGuard>

    <EpisodeCurveDialog
      :event-kind="eventKind"
      :model-value="inspecting !== null"
      :row="inspecting"
      :units="roomUnits"
      :serial="serial"
      :options="curveOptions"
      :series="curve.series.value"
      :loading="curve.loading.value"
      :error="curve.error.value"
      @update:model-value="inspecting = null"
      @update:serial="serial = $event"
    />
  </AppShell>
</template>
