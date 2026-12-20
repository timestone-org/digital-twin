/** @fileoverview 车间与房间级联选择器的状态管理与数据加载组合式函数。 */

import {
  computed,
  onScopeDispose,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'
import type { DtSelectOption, Room, Workshop } from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { listCatalogRooms } from './locationCatalog'

const PAGE_SIZE = 200 // 单页读取上限

// 车间列表超过单页上限时的截断提示文案
export const PARTIAL_WORKSHOPS_HINT = `车间总数超过 ${PAGE_SIZE} 个，列表仅显示前 ${PAGE_SIZE} 个。`

export const ANY_LOCATION = '' // 全部位置选项占位值

/** 级联选择器内部状态集合。 */
interface PickerState {
  workshops: Ref<Workshop[]>
  rooms: Ref<Room[]>
  workshopError: Ref<string | null>
  roomError: Ref<string | null>
  isWorkshopListPartial: Ref<boolean>
  raced: RacedFetch
}

/** 车间与房间级联选择器对外契约。 */
export interface LocationPicker {
  workshops: Ref<Workshop[]>
  rooms: Ref<Room[]>
  workshopId: Ref<string>
  roomId: Ref<string>
  workshopOptions: ComputedRef<DtSelectOption[]>
  roomOptions: ComputedRef<DtSelectOption[]>
  error: ComputedRef<string | null>
  isWorkshopListPartial: Ref<boolean>
  loadWorkshops: () => Promise<void>
  select: (workshopId: string, roomId?: string) => void
}

/**
 * 创建车间与房间级联选择器的共用状态与加载操作。
 * @param placeholder 全部选项文案，省略时不生成全部项
 * @param options 级联选择行为选项
 */
export function useLocationPicker(
  placeholder?: string,
  options: { allowAllWorkshops?: boolean } = {},
): LocationPicker {
  const state: PickerState = {
    workshops: ref<Workshop[]>([]),
    rooms: ref<Room[]>([]),
    workshopError: ref<string | null>(null),
    roomError: ref<string | null>(null),
    isWorkshopListPartial: ref(false),
    raced: useRacedFetch(),
  }
  const workshopId = ref(ANY_LOCATION)
  const roomId = ref(ANY_LOCATION)
  onScopeDispose(state.raced.cancel)

  watch(
    workshopId,
    (next) => {
      state.rooms.value = []
      state.roomError.value = null
      if (next === ANY_LOCATION && !options.allowAllWorkshops) {
        state.raced.cancel()
        roomId.value = ANY_LOCATION
        return
      }
      void loadRooms(state, next, roomId)
    },
    { immediate: options.allowAllWorkshops ?? false },
  )

  return {
    workshops: state.workshops,
    rooms: state.rooms,
    workshopId,
    roomId,
    error: computed(() => state.workshopError.value ?? state.roomError.value),
    isWorkshopListPartial: state.isWorkshopListPartial,
    workshopOptions: computed(() =>
      toOptions(state.workshops.value, placeholder),
    ),
    roomOptions: computed(() => toOptions(state.rooms.value, placeholder)),
    loadWorkshops: () => loadWorkshops(state),
    select: (nextWorkshopId, nextRoomId = ANY_LOCATION) => {
      workshopId.value = nextWorkshopId
      roomId.value = nextRoomId
    },
  }
}

/**
 * 加载车间选项列表并更新截断标记与错误状态。
 * @param state 选择器内部状态
 */
async function loadWorkshops(state: PickerState): Promise<void> {
  try {
    const page = await hvac.listWorkshops({ size: PAGE_SIZE })
    state.workshops.value = page.items
    state.isWorkshopListPartial.value = page.total > page.items.length
    state.workshopError.value = null
  } catch (caught) {
    state.workshopError.value = describeError(caught)
    state.workshops.value = []
  }
}

/**
 * 加载目标车间下的房间选项列表并校验当前选中房间有效性。
 * @param state 选择器内部状态
 * @param target 目标车间标识
 * @param roomId 当前选中的房间标识引用
 */
async function loadRooms(
  state: PickerState,
  target: string,
  roomId: Ref<string>,
): Promise<void> {
  await state.raced.run((signal) => listCatalogRooms(signal, target), {
    ok: (rooms) => {
      state.rooms.value = rooms
      if (!rooms.some((room) => room.id === roomId.value)) {
        roomId.value = ANY_LOCATION
      }
    },
    fail: (caught) => {
      state.roomError.value = describeError(caught)
      roomId.value = ANY_LOCATION
    },
    settled: () => undefined,
  })
}

/**
 * 将位置记录列表转换为下拉选项数组。
 * @param items 包含标识和名称的位置条目
 * @param placeholder 全部选项文案
 */
function toOptions(
  items: readonly { id: string; name: string }[],
  placeholder?: string,
): DtSelectOption[] {
  const options = items.map((item) => ({ value: item.id, label: item.name }))
  if (placeholder === undefined) return options
  return [{ value: ANY_LOCATION, label: placeholder }, ...options]
}
