<script setup lang="ts">
/** @fileoverview 空调台账页面，提供空调建档、编辑、删除、空间筛选与数据达标配置入口。 */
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

// 台账表格列定义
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

// 无数据时展示的空态文案
const BLANK_EMPTY = {
  title: '暂无空调',
  hint: '请先在「空间配置」中创建车间和房间，再登记空调。',
}

const SEARCH_DEBOUNCE_MS = 300 // 搜索输入防抖毫秒数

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
const isRemoving = ref(false)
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

watch([workshopId, roomId], () => {
  const room = rooms.value.find((item) => item.id === roomId.value)
  if (roomId.value !== '' && room?.workshop.id !== workshopId.value) return
  void list.reloadFromFirstPage()
})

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

/** 根据空间准备进度打开建档弹窗或跳转空间配置。 */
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
/** 加载空间列表并处理携带位置参数的建档引导。 */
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
/** 打开新建空调弹窗。 */
function openCreate(): void {
  editing.value = null
  isFormOpen.value = true
}

/**
 * 打开编辑空调弹窗。
 * @param unit 待编辑的空调
 */
function openEdit(unit: AcUnit): void {
  editing.value = unit
  isFormOpen.value = true
}

/**
 * 打开空调数据与达标配置弹窗。
 * @param unit 待配置的空调
 */
function openData(unit: AcUnit): void {
  linked.cancel()
  configuring.value = unit
  isDataOpen.value = true
}

/**
 * 切换数据与达标配置弹窗的显隐状态。
 * @param open 是否打开弹窗
 */
function setDataOpen(open: boolean): void {
  isDataOpen.value = open
  if (!open && selectedLink.value) {
    void router.replace({ query: { ...route.query, configure: undefined } })
  }
}

/**
 * 提示写操作成功并刷新台账列表。
 * @param message 成功提示文案
 */
async function afterWrite(message: string): Promise<void> {
  toast.success(message)
  await list.reload()
}

/**
 * 确认后删除指定空调并刷新台账。
 * @param unit 待删除的空调
 */
async function removeUnit(unit: AcUnit): Promise<void> {
  if (isRemoving.value) return
  isRemoving.value = true
  try {
    const confirmed = await confirm.ask({
      title: '删除空调',
      message: `将从台账中删除「${unit.serial} · ${unit.name}」，且不可恢复。`,
      confirmText: '删除',
      danger: true,
    })
    if (!confirmed) return
    await hvac.deleteAcUnit(unit.id)
    await afterWrite('空调已删除')
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    isRemoving.value = false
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
