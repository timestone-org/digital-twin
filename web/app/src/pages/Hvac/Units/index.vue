<script setup lang="ts">
/**
 * @fileoverview 空调台账：全场空调的建档、改名、改房间与检索。
 *
 * 这一页是一台一台的明细；「谁跟谁在同一个房间」看「空间配置」页。
 * ⚠ 建档必须先有车间与房间——空调不允许处于没有归属的中间态，后端
 * `room_id` NOT NULL。空间本身在「空间配置」页维护，这里只选不建。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { AcUnit, DtDataColumn } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtDataView,
  DtNotice,
  DtTag,
  useConfirm,
  useToast,
  DtButton,
} from '@dt/ui'

import * as hvac from '@/api/hvac'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell, PageWarning } from '@/components/layout'
import { describeError, useAsyncList } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from '@/stores/auth'
import {
  PARTIAL_WORKSHOPS_HINT,
  useLocationPicker,
} from '@/features/hvac/useLocationPicker'
import { formatDateTime } from '@/utils/datetime'
import { listEmptyState } from '@/utils/listEmpty'
import AcDataDialog from './components/AcDataDialog.vue'
import AcUnitFormDialog from './components/AcUnitFormDialog.vue'
import AcUnitRowActions from './components/AcUnitRowActions.vue'
import UnitFilters from './components/UnitFilters.vue'

const COLUMNS: readonly DtDataColumn[] = [
  { key: 'serial', label: '序号', width: '8rem', card: 'title' },
  { key: 'name', label: '名称', width: '14rem', card: 'meta' },
  { key: 'location', label: '所属位置' },
  { key: 'created_at', label: '建档时间', width: '12rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '11rem',
    card: 'actions',
  },
]

const BLANK_EMPTY = {
  title: '还没有空调',
  hint: '先在「空间配置」建好车间与房间，再来这里逐台建档。',
}

// 边打字边发请求会把一次输入变成七八次查询，而结果只有最后一次有用
const SEARCH_DEBOUNCE_MS = 300

const toast = useToast()
const confirm = useConfirm()
const view = useViewMode('hvac-units', 'table')
const {
  workshops,
  select,
  workshopId,
  roomId,
  rooms,
  workshopOptions,
  roomOptions,
  loadWorkshops,
  isWorkshopListPartial,
  error: pickerError,
} = useLocationPicker('全部')

const locationsReady = ref(false)
const setupStep = computed(() => {
  if (!locationsReady.value || pickerError.value) return 'loading'
  if (!workshops.value.length) return 'workshop'
  if (
    !isWorkshopListPartial.value &&
    workshops.value.every((item) => item.room_count === 0)
  )
    return 'room'
  return 'unit'
})
const keyword = ref('')
const editing = ref<AcUnit | null>(null)
const isFormOpen = ref(false)
const configuring = ref<AcUnit | null>(null)
const isDataOpen = ref(false)
const linked = useRacedFetch()
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const selectedLink = computed(() => {
  const id = route.query['configure']
  return typeof id === 'string' && auth.can([PERMISSION_CODES.acManage])
    ? id
    : ''
})
watch(
  selectedLink,
  (id) => {
    linked.cancel()
    if (!id) return
    isDataOpen.value = false
    void linked.run((signal) => hvac.getAcUnit(id, signal), {
      ok: openData,
      fail: (caught) => toast.error(describeError(caught)),
      settled: () => undefined,
    })
  },
  { immediate: true },
)
onUnmounted(linked.cancel)

const list = useAsyncList<AcUnit>((query) =>
  hvac.listAcUnits({
    ...query,
    q: keyword.value || undefined,
    workshop_id: workshopId.value || undefined,
    room_id: roomId.value || undefined,
  }),
)

// ⚠ 定时器必须在卸载时清掉：页面切走后它照样会到点触发，对着已卸载的组件
// 写状态，而这既不报错也不显形，只是偶发地多发一次上一页的请求。
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(keyword, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    void list.reloadFromFirstPage()
  }, SEARCH_DEBOUNCE_MS)
})
onUnmounted(() => {
  clearTimeout(searchTimer)
})

// ⚠ 换车间那一刻房间还是上一个车间的：先拿它去筛新车间必然是空，紧接着选择器
// 把房间作废又会再取一次。等房间被作废时那一次取数就够了
watch([workshopId, roomId], () => {
  const room = rooms.value.find((item) => item.id === roomId.value)
  if (roomId.value !== '' && room?.workshop.id !== workshopId.value) return
  void list.reloadFromFirstPage()
})

// ⚠ 筛出来是空的不等于台账是空的：合成一种的话，选了个没空调的房间，
// 界面会去劝人「先建车间」，而车间早就建好了（见 utils/listEmpty）
const emptyState = computed(() =>
  listEmptyState({
    isFiltered:
      keyword.value.trim() !== '' ||
      workshopId.value !== '' ||
      roomId.value !== '',
    subject: '空调',
    keyword: keyword.value,
    blank: {
      ...BLANK_EMPTY,
      hint: !auth.can([PERMISSION_CODES.acManage])
        ? '请联系管理员配置空间并登记空调。'
        : setupStep.value === 'unit'
          ? '已有可用房间，点击新建空调即可登记。'
          : BLANK_EMPTY.hint,
    },
  }),
)

function startSetup(): void {
  if (setupStep.value === 'unit') {
    openCreate()
    return
  }
  void router.push({
    path: '/hvac/spaces',
    query: { onboard: 'unit', workshop: workshopId.value || undefined },
  })
}
async function loadLocations(): Promise<void> {
  await loadWorkshops()
  locationsReady.value = true
  if (!auth.can([PERMISSION_CODES.acManage]) || pickerError.value) return
  const { workshop, room } = route.query
  if (
    typeof workshop !== 'string' ||
    typeof room !== 'string' ||
    !workshops.value.some((w) => w.id === workshop)
  )
    return
  select(workshop, room)
  openCreate()
  void router.replace({ path: '/hvac/units' })
}
function openCreate(): void {
  editing.value = null
  isFormOpen.value = true
}

function openEdit(unit: AcUnit): void {
  editing.value = unit
  isFormOpen.value = true
}

function openData(unit: AcUnit): void {
  linked.cancel()
  configuring.value = unit
  isDataOpen.value = true
}

function setDataOpen(open: boolean): void {
  isDataOpen.value = open
  if (!open && selectedLink.value) {
    void router.replace({ query: { ...route.query, configure: undefined } })
  }
}

async function afterWrite(message: string): Promise<void> {
  toast.success(message)
  await list.reload()
}

async function removeUnit(unit: AcUnit): Promise<void> {
  const confirmed = await confirm.ask({
    title: '删除空调',
    message: `将从台账中删除「${unit.serial} · ${unit.name}」，且不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!confirmed) return
  try {
    await hvac.deleteAcUnit(unit.id)
    await afterWrite('空调已删除')
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

onMounted(() => {
  void loadLocations()
  void list.reload()
})
</script>

<template>
  <AppShell title="空调台账" subtitle="管理空调信息、数据源和达标范围">
    <template #actions>
      <PermGuard :codes="[PERMISSION_CODES.acManage]" explain>
        <DtButton
          size="sm"
          variant="solid"
          intent="primary"
          icon="plus"
          :disabled="setupStep === 'loading'"
          @click="startSetup"
        >
          {{
            setupStep === 'workshop'
              ? '新建车间'
              : setupStep === 'room'
                ? '新建房间'
                : setupStep === 'unit'
                  ? '新建空调'
                  : '读取空间…'
          }}
        </DtButton>
      </PermGuard>
    </template>

    <!-- h-full + min-h-0 见 AppShell 的契约：main 不滚，高度由页面自己吃满 -->
    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtNotice v-if="pickerError" intent="danger">{{ pickerError }}</DtNotice>
      <PageWarning
        v-else-if="isWorkshopListPartial"
        title="车间列表不完整"
        :message="PARTIAL_WORKSHOPS_HINT"
      />

      <DtDataView
        v-model:view="view"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :rows="list.items.value"
        :loading="list.loading.value"
        :error="list.error.value"
        :pagination="list.pager.value"
        :empty="emptyState"
        :layout="{
          fixedLayout: true,
          minWidth: '53rem',
          cardColumns: 3,
          cardMinWidth: '21rem',
        }"
        @update:page="list.goToPage"
        @update:size="list.setSize"
        @retry="list.reload()"
      >
        <template #toolbar>
          <UnitFilters
            :keyword="keyword"
            :workshop-id="workshopId"
            :room-id="roomId"
            :workshop-options="workshopOptions"
            :room-options="roomOptions"
            @update:keyword="keyword = $event"
            @update:workshop-id="workshopId = $event"
            @update:room-id="roomId = $event"
          />
        </template>

        <template #summary>共 {{ list.total.value }} 台</template>

        <template #cell-serial="{ row }">
          <DtTag mono size="sm" class="max-w-full" :title="row.serial"
            ><span class="min-w-0 truncate">{{ row.serial }}</span></DtTag
          >
        </template>

        <template #cell-name="{ row }">
          <span class="block truncate" :title="row.name">{{ row.name }}</span>
        </template>

        <template #cell-location="{ row }">
          <span
            class="block truncate text-text-secondary"
            :title="`${row.workshop.name} · ${row.room.name}`"
          >
            {{ row.workshop.name }} · {{ row.room.name }}
          </span>
        </template>

        <template #cell-created_at="{ row }">
          <span class="whitespace-nowrap">
            {{ formatDateTime(row.created_at) }}
          </span>
        </template>

        <template #cell-actions="{ row }">
          <AcUnitRowActions
            :unit="row"
            @edit="openEdit($event)"
            @configure="openData($event)"
            @remove="removeUnit($event)"
          />
        </template>
      </DtDataView>
    </div>

    <AcUnitFormDialog
      v-model="isFormOpen"
      :unit="editing"
      :initial-workshop="workshopId"
      :initial-room="roomId"
      @saved="afterWrite($event)"
    />

    <AcDataDialog
      :model-value="isDataOpen"
      :unit="configuring"
      @update:model-value="setDataOpen"
    />
  </AppShell>
</template>
