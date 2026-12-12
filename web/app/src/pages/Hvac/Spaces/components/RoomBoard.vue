<script setup lang="ts">
/**
 * @fileoverview 选中车间的房间总览：每个房间一个容器，容器里是它的空调。
 * ⚠ 空房间也画框：房间是空调互相影响的边界，一个还没装机的房间同样是现场的
 * 一个事实，只列有空调的房间会让人以为它不存在。
 */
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

// 让 auto-fill 负责列宽和断点，读取浏览器排好的实际列数。
const stopWatchingGrid = watch(grid, (host, _, onCleanup) => {
  if (!host) return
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
      empty-title="这个车间还没有房间"
      empty-hint="房间是空调互相影响的边界，先把它分出来。"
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
