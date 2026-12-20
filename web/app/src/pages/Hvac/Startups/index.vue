<script setup lang="ts">
/** @fileoverview 开机事件管理页面，提供按房间筛选、批次抽取、人工排除与曲线查看功能。 */
import { computed, onMounted, ref, watch } from 'vue'
import type { AcDataset, AcUnit, DtSegmentedOption } from '@dt/contracts'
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
import BatchStatusStrip from './components/BatchStatusStrip.vue'
import CoverageSidebar from './components/CoverageSidebar.vue'
import EpisodeCurveDialog from './components/EpisodeCurveDialog.vue'
import EpisodeTable from './components/EpisodeTable.vue'
import ExclusionDialog from './components/ExclusionDialog.vue'
import StartupFilters from './components/StartupFilters.vue'
import {
  EPISODE_PAGE_SIZE,
  describeRebuild,
  rebuildRangeProblem,
  toEpisodeRows,
  type EpisodeRow,
} from './scripts/startupView'
import { useEpisodeCurve } from './scripts/useEpisodeCurve'
import { useStartupBatches } from './scripts/useStartupBatches'

const toast = useToast()
const confirm = useConfirm()
const picker = useLocationPicker('全部', { allowAllWorkshops: true })
const units = useRacedFetch()
const curve = useEpisodeCurve()

const roomUnits = ref<AcUnit[]>([])
const episodeSize = ref(EPISODE_PAGE_SIZE)
const outcome = ref('')
const combination = ref('')
const excluding = ref<EpisodeRow | null>(null)
const inspecting = ref<EpisodeRow | null>(null)
const serial = ref('')
const busy = ref(false)
const actionError = ref<string | null>(null)
const rebuildFrom = ref('')
const rebuildTo = ref('')

const batches = useStartupBatches(() => picker.roomId.value)
const BATCH_POLL_MS = 5000 // 抽取进行中的进度轮询间隔（毫秒）
const batchPolling = useBusyPolling(() => batches.load(), BATCH_POLL_MS)
const episodes = useCursorPages(
  (after) =>
    hvac.listStartupEpisodes(picker.roomId.value, {
      limit: episodeSize.value,
      outcome: outcome.value || undefined,
      running_set: combination.value || undefined,
      ...(after === null ? {} : { after }),
    }),
  describeError,
)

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
const rows = computed(() => toEpisodeRows(episodes.items.value))
const datasets = ref<AcDataset[]>([])
const metrics = computed(() => datasets.value.flatMap((item) => item.metrics))

/** 可用于下钻绘制曲线的运行组合空调选项。 */
const curveOptions = computed<DtSegmentedOption[]>(() => {
  const known = new Set(roomUnits.value.map((unit) => unit.serial))
  return (inspecting.value?.episode.running_set ?? [])
    .filter((item) => known.has(item))
    .map((item) => ({ value: item, label: item }))
})

/** 刷新当前房间的批次、事件列表与空调清单。 */
function reload(): void {
  if (picker.roomId.value === '') return
  void batches.load()
  void episodes.reload()
  void loadUnits()
}

/** 加载当前房间的空调台账列表。 */
async function loadUnits(): Promise<void> {
  const room = picker.roomId.value
  await units.run(() => hvac.listAcUnits({ room_id: room, size: 200 }), {
    ok: (page) => (roomUnits.value = page.items),
    fail: () => (roomUnits.value = []),
    settled: () => undefined,
  })
}

/** 加载当前选中事件与空调的温湿度过程曲线。 */
function loadCurve(): void {
  const row = inspecting.value
  const unit = roomUnits.value.find((item) => item.serial === serial.value)
  if (row === null || unit === undefined) return
  void curve.load(unit.id, row.episode, metrics.value)
}

/**
 * 打开指定开机事件的曲线弹窗并选定默认空调。
 * @param row 待查看曲线的事件行
 */
function onInspect(row: EpisodeRow): void {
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
    await hvac.putStartupExclusion(picker.roomId.value, row.id, reason)
    excluding.value = null
    toast.success('已从训练样本中排除，事件记录仍保留在列表中。')
    await episodes.refresh()
  } catch (caught) {
    actionError.value = describeError(caught)
  } finally {
    busy.value = false
  }
}

/**
 * 确认并撤销指定开机事件的人工排除状态。
 * @param row 待撤销排除的事件行
 */
async function restore(row: EpisodeRow): Promise<void> {
  const confirmed = await confirm.ask({
    title: '撤销排除',
    message: `撤销排除后，${row.started} 的开机事件将重新计入训练数据，原排除原因将被删除。`,
    confirmText: '撤销排除',
    danger: true,
  })
  if (!confirmed) return
  try {
    await hvac.deleteStartupExclusion(picker.roomId.value, row.id)
    toast.success('已撤销排除')
    await episodes.refresh()
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

/** 确认抽取范围并触发开机事件重新抽取。 */
async function onRebuild(): Promise<void> {
  const range = { from: rebuildFrom.value, to: rebuildTo.value }
  if (rebuildRangeProblem(range) !== null) return
  const confirmed = await confirm.ask({
    title: '开始抽取',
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

watch(
  () => picker.roomId.value,
  () => {
    const hadFilter = combination.value !== ''
    combination.value = ''
    if (!hadFilter) {
      reload()
      return
    }
    if (picker.roomId.value === '') return
    void batches.load()
    void loadUnits()
  },
)
watch([outcome, combination, episodeSize], () => {
  if (picker.roomId.value !== '') void episodes.reload()
})
watch(serial, loadCurve)
watch(
  () => batches.isRunning.value,
  (running, was) => {
    batchPolling.sync(running)
    if (was && !running) void episodes.refresh()
  },
)

onMounted(() => {
  void picker.loadWorkshops()
  void hvac
    .listAcDatasets()
    .then((found) => (datasets.value = found))
    .catch(() => undefined)
})
</script>

<template>
  <AppShell title="开机事件" subtitle="每一次从全停到达标的过程，供人工核对">
    <div class="flex h-full min-h-0 flex-col gap-3">
      <StartupFilters
        :workshop-id="picker.workshopId.value"
        :workshop-options="picker.workshopOptions.value"
        :room-id="picker.roomId.value"
        :room-options="roomOptions"
        :outcome="outcome"
        :combination="combination"
        :coverage="batches.coverage.value"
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
        开机事件是房间级的。请选择房间查看开机记录，也可以先按车间筛选。
      </DtNotice>

      <template v-else-if="picker.roomId.value !== ''">
        <BatchStatusStrip
          :batch="batches.current.value"
          :loading="batches.loading.value"
          :is-stale="batches.isStale.value"
          :rebuilding="batches.rebuilding.value"
          :from="rebuildFrom"
          :to="rebuildTo"
          :source-range="batches.sourceRange.value"
          :source-checks="batches.sourceChecks.value"
          @retry="batches.load()"
          @rebuild="onRebuild"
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
            { id: 'episodes', label: '开机事件', size: 3, minSize: 320 },
          ]"
          :stack-at="900"
          storage-key="dt.hvac-startups.layout"
        >
          <template #coverage>
            <CoverageSidebar
              :items="batches.coverage.value"
              :selected="combination"
              @select="combination = $event"
            />
          </template>
          <template #episodes>
            <EpisodeTable
              :rows="rows"
              :loading="episodes.loading.value"
              :page="episodes.pageNumber.value"
              :size="episodeSize"
              :has-next="episodes.hasNext.value"
              :error="episodes.problem.value"
              @update:page="episodes.goToPage"
              @update:size="episodeSize = $event"
              @retry="episodes.reload"
              @inspect="onInspect"
              @exclude="excluding = $event"
              @restore="restore"
            />
          </template>
        </DtResizableLayout>
      </template>
    </div>

    <PermGuard :codes="[PERMISSION_CODES.acManage]">
      <ExclusionDialog
        :model-value="excluding !== null"
        :started-at="excluding?.started ?? ''"
        :busy="busy"
        :error="actionError"
        @update:model-value="excluding = null"
        @submit="submitExclusion"
      />
    </PermGuard>

    <EpisodeCurveDialog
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
