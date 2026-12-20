<script setup lang="ts">
/** @fileoverview 选中车间的房间总览看板，展示各房间及其所属空调。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { AcUnit, Room } from '@dt/contracts'
import { DtPageState } from '@dt/ui'

import RoomGroup from './RoomGroup.vue'

const props = defineProps<{
  rooms: readonly Room[]
  unitsByRoom: ReadonlyMap<string, AcUnit[]>
  selectedIds: readonly string[]
  isSelectable: boolean
  isLoading: boolean
  error: string | null
}>()

const emit = defineEmits<{
  toggle: [unit: AcUnit]
  rename: [room: Room]
  remove: [room: Room]
  retry: []
}>()

const grid = ref<HTMLElement | null>(null)
const columnCount = ref(1)

const stopWatchingGrid = watch(grid, (host, _, onCleanup) => {
  if (!host) return
  /** 根据容器当前网格列模板更新看板列数。 */
  const measure = (): void => {
    const tracks = getComputedStyle(host).gridTemplateColumns
    if (tracks.endsWith('px')) columnCount.value = tracks.split(' ').length
  }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(host)
  onCleanup(() => observer.disconnect())
})
onBeforeUnmount(stopWatchingGrid)

const columns = computed(() => {
  const groups: { id: string; rooms: Room[] }[] = []
  for (const [position, room] of props.rooms.entries()) {
    const group = groups[position % columnCount.value]
    if (group) group.rooms.push(room)
    else groups.push({ id: room.id, rooms: [room] })
  }
  return groups
})

/**
 * 获取指定房间下的空调列表。
 * @param room 目标房间
 */
function unitsOf(room: Room): readonly AcUnit[] {
  return props.unitsByRoom.get(room.id) ?? []
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-auto">
    <DtPageState
      :loading="props.isLoading"
      :error="props.error"
      :empty="props.rooms.length === 0"
      empty-title="当前车间暂无房间"
      empty-hint="请先创建房间，再将空调分配至相应房间。"
      @retry="emit('retry')"
    >
      <div
        ref="grid"
        class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))] items-start gap-3"
      >
        <div
          v-for="column in columns"
          :key="column.id"
          class="flex min-w-0 flex-col gap-3"
        >
          <RoomGroup
            v-for="room in column.rooms"
            :key="room.id"
            :room="room"
            :units="unitsOf(room)"
            :selected-ids="props.selectedIds"
            :is-selectable="props.isSelectable"
            @toggle="emit('toggle', $event)"
            @rename="emit('rename', $event)"
            @remove="emit('remove', $event)"
          />
        </div>
      </div>
    </DtPageState>
  </div>
</template>
