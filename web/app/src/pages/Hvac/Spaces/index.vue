<script setup lang="ts">
/**
 * @fileoverview 空间配置：车间 → 房间 → 空调，把「谁跟谁在同一个空间」画出来。
 *
 * ⚠ 这一页的主张就一句：**框在同一个房间里的空调会互相影响**。所以房间画成
 * 容器而不是一列文字，空房间也照样画框——空房间同样是现场的一个事实。
 * 单台空调的建档与改名在「空调台账」页，这里只管它落在哪个房间。
 */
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
function registerUnit(room: string) {
  void router.push({
    path: '/hvac/units',
    query: { workshop: board.workshopId.value, room },
  })
}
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

/** 闸 3：能不能改由后端说了算，这里只决定给不给点。 */
const canManage = computed(() => auth.can([PERMISSION_CODES.acManage]))

const roomOptions = computed<DtSelectOption[]>(() =>
  board.rooms.value.map((room) => ({ value: room.id, label: room.name })),
)

const dialogCopy = computed(() =>
  task.value === null
    ? { title: '', description: '', initial: '', done: '' }
    : copyOf(task.value),
)

function toggleUnit(unit: AcUnit): void {
  selectedIds.value = selectedIds.value.includes(unit.id)
    ? selectedIds.value.filter((id) => id !== unit.id)
    : [...selectedIds.value, unit.id]
}

async function selectWorkshop(workshopId: string): Promise<void> {
  // 换车间即作废选择：留着的话「已选 3 台」指的是另一个车间的机器
  selectedIds.value = []
  await board.select(workshopId)
}

function openTask(next: SpaceTask): void {
  dialogError.value = null
  task.value = next
}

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
async function removeWorkshop(workshop: Workshop): Promise<void> {
  // ⚠ 删不成就别问：摆一个红色「删除」去发一个注定被拒的请求，等于教人做一件
  // 做不成的事。这时候该说的是「为什么不行、先做什么」
  if (workshop.room_count > 0) {
    toast.warning(
      `车间「${workshop.name}」下还有 ${workshop.room_count} 个房间，` +
        '先把房间移走或删掉才能删车间。',
    )
    return
  }
  const confirmed = await confirm.ask({
    title: '删除车间',
    message: `将删除车间「${workshop.name}」，且不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!confirmed) return
  await runWrite(() => hvac.deleteWorkshop(workshop.id), '车间已删除')
}

async function removeRoom(room: Room): Promise<void> {
  const count = board.unitsByRoom.value.get(room.id)?.length ?? 0
  if (count > 0) {
    toast.warning(
      `房间「${room.name}」里还有 ${count} 台空调，` +
        '先把它们改派到别的房间才能删这个房间。',
    )
    return
  }
  const confirmed = await confirm.ask({
    title: '删除房间',
    message: `将删除房间「${room.name}」，且不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!confirmed) return
  await runWrite(() => hvac.deleteRoom(room.id), '房间已删除')
}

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

/** 车间栏上的两个计数来自后端，任何写操作之后两边都要重取。 */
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

          <!-- 一个车间都没有时只留下面那句「先选一个车间」，不再叠一句「还没有房间」 -->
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
            title="先选一个车间"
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
