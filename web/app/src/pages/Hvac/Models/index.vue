<script setup lang="ts">
/**
 * @fileoverview 达标预测：左选房间、右看该房间的模型，建、看、重训、删。
 *
 * ⚠ 训练是异步的：列表上有 queued/training 的行就轮询刷新，全部到终态即停。
 * 轮询只替换模型数组，**不许顺带重置左栏选中或表格排序态**。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { PERMISSION_CODES } from '@dt/contracts'
import { useAuthStore } from '@/stores/auth'
import {
  applyRoomEvaluations,
  readRowEvaluation,
} from './scripts/roomEvaluations'
import type { AcModel, DtTableSort, Room } from '@dt/contracts'
import {
  DtButton,
  DtEmpty,
  DtResizableLayout,
  useConfirm,
  useToast,
} from '@dt/ui'

import * as hvac from '@/api/hvac'
import { AppShell } from '@/components/layout'
import { describeError } from '@/composables/useAsyncList'
import { useBusyPolling } from '@/composables/useBusyPolling'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { listCatalogRooms } from '@/features/hvac/locationCatalog'
import { useViewMode } from '@/composables/useViewMode'
import CreateModelDialog from './components/CreateModelDialog.vue'
import ModelTable from './components/ModelTable.vue'
import RoomHeader from './components/RoomHeader.vue'
import RoomSidebar from './components/RoomSidebar.vue'
import { buildRoomListing, resolveRoomId } from './scripts/roomGroups'
import {
  isModelBusy,
  sortModelRows,
  toModelRows,
  type ModelRow,
} from '@/features/hvac/modelView'

// 训练中列表的刷新间隔
const POLL_INTERVAL_MS = 5000

const route = useRoute()
const router = useRouter()
const toast = useToast()
const confirm = useConfirm()
const fetcher = useRacedFetch()
const roomFetcher = useRacedFetch()
const polling = useBusyPolling(load, POLL_INTERVAL_MS)
const view = useViewMode('hvac-models')

const models = ref<AcModel[]>([])
const rooms = ref<Room[]>([])
const roomsError = ref<string | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const isCreating = ref(false)
const roomId = ref('')
const sort = ref<DtTableSort | null>({ key: 'r2', desc: true })

const listing = computed(() => buildRoomListing(rooms.value, models.value))
const current = computed(
  () =>
    listing.value.entries.find((entry) => entry.id === roomId.value) ?? null,
)
const roomModels = computed(() =>
  models.value.filter((model) => model.room.id === roomId.value),
)
const evalFetch = useRacedFetch()
const auth = useAuthStore()
const mayViewEvaluations = computed(() =>
  auth.can([PERMISSION_CODES.modelingView]),
)
type RoomEvaluation = Awaited<ReturnType<typeof readRowEvaluation>>
const evaluations = ref(new Map<string, RoomEvaluation>())
const evaluationRevision = computed(() =>
  JSON.stringify(
    roomModels.value.map((m) => [
      m.id,
      m.status,
      m.updated_at,
      m.training_pipeline_id,
      m.workflow_run_id,
    ]),
  ),
)
watch(
  [roomId, evaluationRevision, mayViewEvaluations],
  () => {
    const items = roomModels.value
    const mayView = mayViewEvaluations.value
    evaluations.value = new Map()
    void evalFetch.run(
      async (signal) => {
        const results = new Map<string, RoomEvaluation>()
        for (
          let offset = 0;
          offset < items.length && !signal.aborted;
          offset += 4
        ) {
          await Promise.all(
            items.slice(offset, offset + 4).map(async (m) => {
              results.set(m.id, await readRowEvaluation(m, mayView, signal))
            }),
          )
        }
        return results
      },
      {
        ok: (value) => {
          evaluations.value = value
        },
        fail: (cause) => {
          error.value = describeError(cause)
        },
        settled: () => undefined,
      },
    )
  },
  { immediate: true },
)
onBeforeUnmount(evalFetch.cancel)
const rows = computed<ModelRow[]>(() =>
  sortModelRows(
    applyRoomEvaluations(toModelRows(roomModels.value), evaluations.value),
    sort.value,
  ),
)
// ⚠ 只有还挂着空调的房间才预填：左栏为了保住历史模型也收没有空调的房间，
// 而新建对话框的房间选择器只列有空调的，预填一个不在选项里的 id 会让它显示空白
const createRoomId = computed(() =>
  (current.value?.acUnitCount ?? 0) > 0 ? roomId.value : '',
)

// 首次选中要等两条取数都回来：模型数既决定「哪些房间进栏」，也决定兜底选谁
let roomsSettled = false
let modelsSettled = false
let selectionPending = true

onMounted(() => {
  void load()
  void loadRooms()
})

onBeforeUnmount(() => {
  fetcher.cancel()
  roomFetcher.cancel()
})

async function load(): Promise<void> {
  if (polling.isDisposed()) return
  loading.value = true
  await fetcher.run(() => hvac.listAcModels(), {
    ok: (items) => {
      models.value = items
      error.value = null
      polling.sync(items.some(isModelBusy))
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
      modelsSettled = true
      resolveSelection()
    },
  })
}

async function loadRooms(): Promise<void> {
  await roomFetcher.run(listCatalogRooms, {
    ok: (items) => {
      rooms.value = items
      roomsError.value = null
    },
    fail: (caught) => {
      rooms.value = []
      roomsError.value = describeError(caught)
    },
    settled: () => {
      roomsSettled = true
      resolveSelection()
    },
  })
}

/** 重取房间列表，并按地址栏重新落定选中项。 */
function retryRooms(): void {
  selectionPending = true
  void loadRooms()
}

/** 首次落定选中项：地址栏给的那个存在就用它，否则按兜底次序挑一个。 */
function resolveSelection(): void {
  if (!selectionPending || !roomsSettled || !modelsSettled) return
  selectionPending = false
  selectRoom(resolveRoomId(listing.value.entries, wantedRoomId()))
}

/** 地址栏里带来的房间。⚠ 校验要等房间列表到手再做，否则会洗掉深链。 */
function wantedRoomId(): string {
  const raw = route.query['room']
  if (Array.isArray(raw)) return raw[0] ?? ''
  return typeof raw === 'string' ? raw : ''
}

/**
 * 选中一个房间并写回地址栏。
 * ⚠ 用 replace 不用 push：房间是页内筛选不是导航步骤，push 会让后退键把
 * 用户一个一个倒着走过点过的每个房间。
 * @param id 房间 id，空串表示没有可选的房间
 */
function selectRoom(id: string): void {
  roomId.value = id
  if (id === '' || wantedRoomId() === id) return
  void router.replace({ query: { ...route.query, room: id } })
}

function open(row: ModelRow): void {
  void router.push(`/hvac/models/${row.id}`)
}

async function retrain(row: ModelRow): Promise<void> {
  try {
    await hvac.retrainAcModel(row.id)
    toast.success('重训已排队')
    await load()
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

async function remove(row: ModelRow): Promise<void> {
  const accepted = await confirm.ask({
    title: '删除模型',
    message: `「${row.name}」的评估与逐条对比会一并删除，此操作不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!accepted) return
  try {
    await hvac.deleteAcModel(row.id)
    toast.success('已删除')
    await load()
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

function onCreated(modelId: string): void {
  isCreating.value = false
  toast.success('模型已创建')
  void router.push(`/hvac/models/${modelId}`)
}
</script>

<template>
  <AppShell title="达标预测" subtitle="按房间管理开机达标和关机失标预测">
    <DtResizableLayout
      class="h-full min-h-0"
      storage-key="dt.hvac-models.layout"
      :stack-at="1200"
      :panes="[
        { id: 'rooms', label: '房间列表', size: 22, minSize: 220 },
        { id: 'models', label: '预测模型', size: 78, minSize: 360 },
      ]"
    >
      <template #rooms>
        <RoomSidebar
          class="min-h-0 flex-1"
          :entries="listing.entries"
          :hidden-count="listing.hiddenCount"
          :selected="roomId"
          @select="selectRoom"
        />
      </template>
      <template #models>
        <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <template v-if="current">
            <RoomHeader :room="current" @create="isCreating = true" />

            <ModelTable
              :rows="rows"
              :loading="loading"
              :error="error"
              :sort="sort"
              :view="view"
              @open="open"
              @retrain="retrain"
              @remove="remove"
              @retry="load"
              @update:sort="sort = $event"
              @update:view="view = $event"
            />
          </template>

          <DtEmpty
            v-else-if="roomsError"
            icon="alert-circle"
            title="房间列表取不到"
            :hint="roomsError"
          >
            <DtButton variant="outline" size="sm" @click="retryRooms">
              重试
            </DtButton>
          </DtEmpty>
          <DtEmpty
            v-else
            icon="building"
            title="先配置房间"
            hint="先在空间配置页建车间与房间，并把空调挂到房间上。"
          />
        </div>
      </template>
    </DtResizableLayout>

    <CreateModelDialog
      :open="isCreating"
      :rooms="rooms"
      :room-id="createRoomId"
      @close="isCreating = false"
      @created="onCreated"
    />
  </AppShell>
</template>
