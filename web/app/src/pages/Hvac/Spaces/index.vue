<script setup lang="ts">
/** @fileoverview 空间配置页面，用于管理车间、房间与空调归属关系。 */
import { useRoute, useRouter } from 'vue-router'
import { computed, onMounted, ref } from 'vue'
import type { AcUnit, DtSelectOption, Room, Workshop } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtEmpty,
  DtResizableLayout,
  useConfirm,
  useToast,
  DtButton,
} from '@dt/ui'

import * as hvac from '@/api/hvac'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell, PageWarning } from '@/components/layout'
import { describeError } from '@/composables/useAsyncList'
import { useAuthStore } from '@/stores/auth'
import RelocateBar from './components/RelocateBar.vue'
import RoomBoard from './components/RoomBoard.vue'
import SpaceNameDialog from './components/SpaceNameDialog.vue'
import WorkshopRail from './components/WorkshopRail.vue'
import { copyOf, submitTask, type SpaceTask } from './scripts/spaceTask'
import { useSpaceBoard } from './scripts/useSpaceBoard'

const toast = useToast()
const confirm = useConfirm()
const auth = useAuthStore()
const board = useSpaceBoard()
const router = useRouter()
const route = useRoute()
const onboarding = computed(
  () => route.query.onboard === 'unit' && canManage.value,
)
const initialized = ref(false)
const recentRoom = ref('')
/**
 * 跳转至空调台账页为指定房间登记空调。
 * @param room 目标房间标识
 */
function registerUnit(room: string) {
  void router.push({
    path: '/hvac/units',
    query: { workshop: board.workshopId.value, room },
  })
}
/** 根据当前是否已选中车间打开新建房间或新建车间弹窗。 */
function nextStep() {
  const workshopId = board.workshopId.value
  openTask(
    workshopId
      ? { kind: 'room-create', workshopId }
      : { kind: 'workshop-create' },
  )
}

const selectedIds = ref<string[]>([])
const task = ref<SpaceTask | null>(null)
const isDialogBusy = ref(false)
const dialogError = ref<string | null>(null)
const isRelocating = ref(false)
const isRemoving = ref(false)

const canManage = computed(() => auth.can([PERMISSION_CODES.acManage]))

const roomOptions = computed<DtSelectOption[]>(() =>
  board.rooms.value.map((room) => ({ value: room.id, label: room.name })),
)

const dialogCopy = computed(() =>
  task.value === null
    ? { title: '', description: '', initial: '', done: '' }
    : copyOf(task.value),
)

/**
 * 切换指定空调的选中状态。
 * @param unit 目标空调
 */
function toggleUnit(unit: AcUnit): void {
  selectedIds.value = selectedIds.value.includes(unit.id)
    ? selectedIds.value.filter((id) => id !== unit.id)
    : [...selectedIds.value, unit.id]
}

/**
 * 切换当前车间并清空已选空调。
 * @param workshopId 目标车间标识
 */
async function selectWorkshop(workshopId: string): Promise<void> {
  selectedIds.value = []
  await board.select(workshopId)
}

/**
 * 打开指定空间维护任务的弹窗并清除历史错误。
 * @param next 待执行的维护任务
 */
function openTask(next: SpaceTask): void {
  dialogError.value = null
  task.value = next
}

/**
 * 提交车间或房间的名称变更并刷新看板。
 * @param name 表单提交的名称
 */
async function submitName(name: string): Promise<void> {
  const current = task.value
  if (current === null) return
  isDialogBusy.value = true
  dialogError.value = null
  try {
    const created = await submitTask(current, name)
    task.value = null
    toast.success(copyOf(current).done)
    if (current.kind === 'workshop-create' && created)
      board.workshopId.value = created
    await refresh()
    if (created) continueSetup(current, created)
  } catch (caught) {
    dialogError.value = describeError(caught)
  } finally {
    isDialogBusy.value = false
  }
}

/**
 * 在新建车间或房间后衔接引导流程的下一步操作。
 * @param current 刚完成的维护任务
 * @param created 新建记录的标识
 */
function continueSetup(current: SpaceTask, created: string) {
  if (
    current.kind === 'workshop-create' &&
    onboarding.value &&
    created === board.workshopId.value
  )
    nextStep()
  if (
    current.kind === 'room-create' &&
    current.workshopId === board.workshopId.value
  ) {
    recentRoom.value = created
    if (onboarding.value) registerUnit(created)
  }
}
/**
 * 校验并确认删除指定车间。
 * @param workshop 待删除的车间
 */
async function removeWorkshop(workshop: Workshop): Promise<void> {
  if (isRemoving.value) return
  if (workshop.room_count > 0) {
    toast.warning(
      `车间「${workshop.name}」仍有 ${workshop.room_count} 个房间。` +
        '删除车间前，请先移出或删除所有房间。',
    )
    return
  }
  isRemoving.value = true
  try {
    const confirmed = await confirm.ask({
      title: '删除车间',
      message: `将删除车间「${workshop.name}」，且不可恢复。`,
      confirmText: '删除',
      danger: true,
    })
    if (!confirmed) return
    await runWrite(() => hvac.deleteWorkshop(workshop.id), '车间已删除')
  } finally {
    isRemoving.value = false
  }
}

/**
 * 校验并确认删除指定房间。
 * @param room 待删除的房间
 */
async function removeRoom(room: Room): Promise<void> {
  if (isRemoving.value) return
  const count = board.unitsByRoom.value.get(room.id)?.length ?? 0
  if (count > 0) {
    toast.warning(
      `房间「${room.name}」仍有 ${count} 台空调。` +
        '删除房间前，请先将空调改派至其他房间。',
    )
    return
  }
  isRemoving.value = true
  try {
    const confirmed = await confirm.ask({
      title: '删除房间',
      message: `将删除房间「${room.name}」，且不可恢复。`,
      confirmText: '删除',
      danger: true,
    })
    if (!confirmed) return
    await runWrite(() => hvac.deleteRoom(room.id), '房间已删除')
  } finally {
    isRemoving.value = false
  }
}

/**
 * 将当前选中的空调批量改派到目标房间并刷新看板。
 * @param roomId 目标房间标识
 */
async function relocate(roomId: string): Promise<void> {
  isRelocating.value = true
  try {
    const result = await hvac.relocateAcUnits(selectedIds.value, roomId)
    selectedIds.value = []
    toast.success(`已把 ${result.moved_count} 台改派到「${result.room.name}」`)
    await refresh()
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    isRelocating.value = false
  }
}

/**
 * 执行空间写操作并在成功后提示及刷新数据。
 * @param action 待执行的异步写操作
 * @param message 成功提示文案
 */
async function runWrite(
  action: () => Promise<void>,
  message: string,
): Promise<void> {
  try {
    await action()
    toast.success(message)
    await refresh()
  } catch (caught) {
    toast.error(describeError(caught))
  }
}

/** 重新加载车间列表与当前车间看板数据。 */
async function refresh(): Promise<void> {
  await board.loadWorkshops()
  await board.loadBoard()
}

onMounted(async () => {
  if (onboarding.value && typeof route.query.workshop === 'string')
    board.workshopId.value = route.query.workshop
  await refresh()
  initialized.value = true
  if (onboarding.value && !board.workshopsError.value && !board.error.value)
    nextStep()
})
</script>

<template>
  <AppShell title="空间配置" subtitle="选择车间查看房间，选中空调可批量改派">
    <template #actions>
      <PermGuard :codes="[PERMISSION_CODES.acManage]" explain>
        <DtButton
          size="sm"
          :disabled="!initialized || !!board.workshopsError.value"
          variant="solid"
          intent="primary"
          icon="plus"
          @click="nextStep"
        >
          {{ board.workshopId.value ? '新建房间' : '新建车间' }}
        </DtButton>
      </PermGuard>
    </template>

    <DtResizableLayout
      class="h-full min-h-0"
      storage-key="dt.hvac-spaces.layout"
      :stack-at="800"
      :panes="[
        { id: 'workshops', label: '车间列表', size: 24, minSize: 220 },
        { id: 'rooms', label: '空间配置', size: 76, minSize: 320 },
      ]"
    >
      <template #workshops>
        <WorkshopRail
          :workshops="board.workshops.value"
          :error="board.workshopsError.value"
          :active-id="board.workshopId.value"
          @select="selectWorkshop($event)"
          @create="openTask({ kind: 'workshop-create' })"
          @rename="openTask({ kind: 'workshop-rename', workshop: $event })"
          @remove="removeWorkshop($event)"
          @retry="refresh()"
        />
      </template>
      <template #rooms>
        <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <PageWarning
            v-if="board.partialHint.value"
            title="空间数据不完整"
            :message="board.partialHint.value"
          />

          <DtButton
            v-if="
              canManage &&
              recentRoom &&
              board.rooms.value.some((room) => room.id === recentRoom)
            "
            class="self-start"
            size="sm"
            @click="registerUnit(recentRoom)"
            >为新房间登记空调</DtButton
          >
          <RelocateBar
            v-if="selectedIds.length > 0"
            :count="selectedIds.length"
            :room-options="roomOptions"
            :is-busy="isRelocating"
            @relocate="relocate($event)"
            @clear="selectedIds = []"
          />

          <RoomBoard
            v-if="board.workshopId.value !== '' || board.loading.value"
            :rooms="board.rooms.value"
            :units-by-room="board.unitsByRoom.value"
            :selected-ids="selectedIds"
            :is-selectable="canManage"
            :is-loading="board.loading.value"
            :error="board.error.value"
            @toggle="toggleUnit($event)"
            @rename="openTask({ kind: 'room-rename', room: $event })"
            @remove="removeRoom($event)"
            @retry="refresh()"
          />

          <DtEmpty
            v-if="
              board.workshopId.value === '' &&
              !board.loading.value &&
              !board.workshopsError.value
            "
            class="flex-1"
            icon="building"
            title="请选择车间"
            :hint="
              canManage
                ? '请先新建车间，再建立房间并登记空调。'
                : '请联系管理员建立车间和房间。'
            "
          />
        </div>
      </template>
    </DtResizableLayout>

    <SpaceNameDialog
      :model-value="task !== null"
      :title="dialogCopy.title"
      :description="dialogCopy.description"
      :initial="dialogCopy.initial"
      :is-busy="isDialogBusy"
      :error="dialogError"
      @update:model-value="task = null"
      @submit="submitName($event)"
    />
  </AppShell>
</template>
