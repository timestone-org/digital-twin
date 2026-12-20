<script setup lang="ts">
/** @fileoverview 按房间创建预测工作流、查看训练结果及连接预测服务。 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { PERMISSION_CODES, type AcModel, type Room } from '@dt/contracts'
import { DtButton, DtEmpty, DtNotice, DtPageState, DtSegmented } from '@dt/ui'
import { listAcModels } from '@/api/hvac'
import { AppShell } from '@/components/layout'
import PermGuard from '@/components/PermGuard.vue'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useBusyPolling } from '@/composables/useBusyPolling'
import { listCatalogRooms } from '@/features/hvac/locationCatalog'
import { isModelBusy } from '@/features/hvac/modelView'
import { useAuthStore } from '@/stores/auth'
import RoomSidebar from '../Models/components/RoomSidebar.vue'
import { buildRoomListing, resolveRoomId } from '../Models/scripts/roomGroups'
import WorkflowCreateDialog from './components/WorkflowCreateDialog.vue'
import RoomWorkflows from './components/RoomWorkflows.vue'
import RoomServices from './components/RoomServices.vue'
import RoomTrainingPanel from './components/RoomTrainingPanel.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const catalog = useRacedFetch()
const readModels = useRacedFetch()
const rooms = ref<Room[]>([])
const models = ref<AcModel[]>([])
const loadingRooms = ref(true)
const loadingModels = ref(true)
const roomError = ref('')
const modelError = ref('')
const creating = ref(false)
const bindPipeline = ref('')
const draftRevision = ref(0)
const listing = computed(() =>
  buildRoomListing(rooms.value, models.value, true),
)
const roomId = computed(() => {
  const requested = route.query['room']
  const entries = listing.value.entries
  if (
    typeof requested === 'string' &&
    entries.some((item) => item.id === requested)
  )
    return requested
  const configured = entries.filter(
    (item) => item.acUnitCount || item.modelCount,
  )
  return resolveRoomId(configured.length ? configured : entries, '')
})
const room = computed(() =>
  rooms.value.find((item) => item.id === roomId.value),
)
const roomModels = computed(() =>
  models.value.filter((item) => item.room.id === roomId.value),
)
const tabs = [
  { value: 'workflows', label: '工作流与训练' },
  { value: 'assessment', label: '模型评估' },
  { value: 'service', label: '推荐与发布' },
]
const tab = computed(
  () =>
    tabs.find((item) => item.value === route.query['view'])?.value ??
    (auth.can([PERMISSION_CODES.modelingView]) ? 'workflows' : 'assessment'),
)
const polling = useBusyPolling(loadModels, 5000)
/**
 * 更新当前路由查询参数以切换房间或工作区视图。
 * @param query 待合并的查询参数
 */
function filter(query: Record<string, string>): void {
  void router.replace({ query: { ...route.query, ...query } })
}
/** 加载全部可用房间目录。 */
function loadRooms(): void {
  roomError.value = ''
  loadingRooms.value = true
  void catalog.run(listCatalogRooms, {
    ok: (result) => {
      rooms.value = result
    },
    fail: (error) => {
      roomError.value = describeError(error)
    },
    settled: () => {
      loadingRooms.value = false
    },
  })
}
/** 加载预测配置列表并同步忙碌状态轮询。 */
async function loadModels(): Promise<void> {
  await readModels.run(() => listAcModels(), {
    ok: (result) => {
      models.value = result
      modelError.value = ''
      polling.sync(result.some(isModelBusy))
    },
    fail: (error) => {
      modelError.value = describeError(error)
      polling.stop()
    },
    settled: () => {
      loadingModels.value = false
    },
  })
}
/**
 * 处理工作流创建完成后的页面跳转或绑定衔接。
 * @param id 新建工作流标识
 * @param trained 是否继续进入绑定与训练流程
 */
function workflowDone(id: string, trained: boolean): void {
  creating.value = false
  if (trained) {
    bindPipeline.value = id
    draftRevision.value++
    filter({ view: 'workflows' })
  } else void router.push('/modeling/pipelines/' + id)
}
/**
 * 在训练启动后切换到对应配置的评估视图并刷新列表。
 * @param id 预测配置标识
 */
function trainingStarted(id: string): void {
  filter({ view: 'assessment', model: id })
  void loadModels()
}
/**
 * 在配置创建后跳转至其发布配置页。
 * @param id 预测配置标识
 */
function serviceCreated(id: string): void {
  void router.push({
    path: '/hvac/models/' + id,
    query: { from: 'studio', tab: 'publication' },
  })
}
loadRooms()
void loadModels()
onBeforeUnmount(() => {
  catalog.cancel()
  readModels.cancel()
})
</script>
<template>
  <AppShell title="空调预测工作台" :compact-navigation-at="1400">
    <div v-if="roomError || modelError" role="alert">
      <DtNotice intent="danger">
        {{ roomError || modelError }}
        <DtButton
          variant="ghost"
          size="sm"
          @click="roomError ? loadRooms() : loadModels()"
        >
          重新加载
        </DtButton>
      </DtNotice>
    </div>
    <DtPageState
      v-else-if="loadingRooms || loadingModels"
      :loading="true"
      :empty="false"
    />
    <div
      v-else-if="room"
      class="grid h-full min-h-0 grid-cols-[minmax(13rem,17rem)_minmax(0,1fr)] gap-4"
    >
      <RoomSidebar
        class="h-full"
        :entries="listing.entries"
        :hidden-count="listing.hiddenCount"
        :selected="roomId"
        @select="filter({ room: $event })"
      />
      <div
        :key="room.id"
        class="min-h-0 w-full min-w-0 max-w-[100rem] overflow-y-auto"
      >
        <header
          class="mb-4 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border-subtle bg-surface-raised p-4"
        >
          <div>
            <p class="mb-1 text-xs text-text-secondary">
              {{ room.workshop.name }}
            </p>
            <h2 class="font-display text-2xl font-semibold text-text-title">
              {{ room.name }}
            </h2>
            <p class="mt-1 text-sm text-text-secondary">
              {{ room.ac_unit_count }} 台空调 ·
              {{ roomModels.length }} 份预测配置
            </p>
          </div>
          <RouterLink
            v-if="room.ac_unit_count === 0"
            to="/hvac/spaces"
            class="text-sm text-accent-on-surface"
          >
            在空间配置中分配空调
          </RouterLink>
          <PermGuard
            v-else
            :codes="[
              PERMISSION_CODES.modelingView,
              PERMISSION_CODES.modelingManage,
            ]"
            explain
          >
            <DtButton icon="plus" intent="primary" @click="creating = true">
              创建工作流
            </DtButton>
          </PermGuard>
        </header>
        <DtSegmented
          aria-label="房间预测工作区"
          variant="tabs"
          :model-value="tab"
          :options="tabs"
          @update:model-value="filter({ view: $event })"
        />
        <div class="pt-4">
          <template v-if="tab === 'workflows'">
            <RoomWorkflows
              v-if="auth.can([PERMISSION_CODES.modelingView])"
              :key="draftRevision"
              :initial-binding="bindPipeline"
              :room-id="room.id"
              :models="roomModels"
              @binding-opened="bindPipeline = ''"
              @applied="serviceCreated"
              @training-started="trainingStarted"
            />
            <DtNotice v-else intent="info">
              查看训练工作流需要分析建模查看权限。房间的模型评估可在「模型评估」查看。
            </DtNotice>
          </template>
          <section v-else-if="tab === 'assessment'" class="grid gap-5">
            <RoomTrainingPanel
              :initial-model="
                typeof route.query.model === 'string' ? route.query.model : ''
              "
              :models="roomModels"
              @go-workflows="filter({ view: 'workflows' })"
            />
          </section>
          <RoomServices v-else :models="roomModels" />
        </div>
      </div>
      <WorkflowCreateDialog
        v-if="creating"
        :key="'create-' + room.id"
        :room="room"
        @close="creating = false"
        @created="workflowDone($event, false)"
        @trained="workflowDone($event, true)"
      />
    </div>
    <DtEmpty
      v-else
      title="暂无可用房间"
      hint="在空间配置中为房间分配空调后，即可创建工作流。"
    >
      <RouterLink to="/hvac/spaces"> 打开空间配置 </RouterLink>
    </DtEmpty>
  </AppShell>
</template>
