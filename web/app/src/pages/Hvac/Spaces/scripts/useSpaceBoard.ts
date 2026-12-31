/** @fileoverview 空间配置页数据加载与车间切换状态管理。 */

import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { AcUnit, Room, Workshop } from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'

import { describePartial, groupByRoom, type BoardPages } from './boardData'

const PAGE_SIZE = 200 // 单次拉取的最大条数

/** 空间总览内部可变状态集合。 */
interface BoardState {
  workshops: Ref<Workshop[]>
  rooms: Ref<Room[]>
  units: Ref<AcUnit[]>
  workshopId: Ref<string>
  loading: Ref<boolean>
  error: Ref<string | null>
  workshopsError: Ref<string | null>
  partialHint: Ref<string | null>
  raced: RacedFetch
}

/** 空间配置页对外暴露的状态与操作集合。 */
export interface SpaceBoard {
  workshops: Ref<Workshop[]>
  rooms: Ref<Room[]>
  units: Ref<AcUnit[]>
  workshopId: Ref<string>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** 车间列表加载错误信息。 */
  workshopsError: Ref<string | null>
  /** 数据未取全时的提示信息。 */
  partialHint: Ref<string | null>
  unitsByRoom: ComputedRef<Map<string, AcUnit[]>>
  loadWorkshops: () => Promise<void>
  loadBoard: () => Promise<void>
  select: (nextWorkshopId: string) => Promise<void>
}

/** 创建空间配置页数据状态与操作控制器。 */
export function useSpaceBoard(): SpaceBoard {
  const state: BoardState = {
    workshops: ref<Workshop[]>([]),
    rooms: ref<Room[]>([]),
    units: ref<AcUnit[]>([]),
    workshopId: ref(''),
    loading: ref(false),
    error: ref<string | null>(null),
    workshopsError: ref<string | null>(null),
    partialHint: ref<string | null>(null),
    raced: useRacedFetch(),
  }

  return {
    workshops: state.workshops,
    rooms: state.rooms,
    units: state.units,
    workshopId: state.workshopId,
    loading: state.loading,
    error: state.error,
    workshopsError: state.workshopsError,
    partialHint: state.partialHint,
    unitsByRoom: computed(() => groupByRoom(state.units.value)),
    loadWorkshops: () => loadWorkshops(state),
    loadBoard: () => loadBoard(state),
    select: (nextWorkshopId) => select(state, nextWorkshopId),
  }
}

/**
 * 加载车间列表并维护当前选中车间。
 * @param state 空间总览状态
 */
async function loadWorkshops(state: BoardState): Promise<void> {
  try {
    const page = await hvac.listWorkshops({ size: PAGE_SIZE })
    state.workshops.value = page.items
    state.workshopsError.value = null
    if (!page.items.some((item) => item.id === state.workshopId.value)) {
      state.workshopId.value = page.items[0]?.id ?? ''
    }
  } catch (caught) {
    state.workshopsError.value = describeError(caught)
    state.workshops.value = []
  }
}

/**
 * 加载当前选中车间下的房间与空调数据。
 * @param state 空间总览状态
 */
async function loadBoard(state: BoardState): Promise<void> {
  const target = state.workshopId.value
  if (target === '') {
    state.rooms.value = []
    state.units.value = []
    return
  }
  state.loading.value = true
  state.error.value = null
  await state.raced.run(() => fetchBoard(target), {
    ok: (pages) => {
      state.rooms.value = pages.rooms.items
      state.units.value = pages.units.items
      state.partialHint.value = describePartial(pages)
    },
    fail: (caught) => {
      state.error.value = describeError(caught)
      state.rooms.value = []
      state.units.value = []
      state.partialHint.value = null
    },
    settled: () => {
      state.loading.value = false
    },
  })
}

/**
 * 切换当前选中车间并重新加载看板数据。
 * @param state 空间总览状态
 * @param next 目标车间 ID
 */
async function select(state: BoardState, next: string): Promise<void> {
  if (next === state.workshopId.value) return
  state.workshopId.value = next
  state.rooms.value = []
  state.units.value = []
  state.partialHint.value = null
  await loadBoard(state)
}

/**
 * 获取指定车间下的房间与空调分页数据。
 * @param workshopId 车间 ID
 */
async function fetchBoard(workshopId: string): Promise<BoardPages> {
  const [rooms, units] = await Promise.all([
    hvac.listRooms({ workshop_id: workshopId, size: PAGE_SIZE }),
    hvac.listAcUnits({ workshop_id: workshopId, size: PAGE_SIZE }),
  ])
  return { rooms, units }
}
