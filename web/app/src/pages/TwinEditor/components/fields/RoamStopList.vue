<script setup lang="ts">
/**
 * @fileoverview 漫游轨迹站点列表编辑组件，支持从预设视点中添加、排序与移除站点，并保留悬空引用提示。
 */
import type { TwinCamera, TwinRoamTour } from '@dt/twin-config'
import { DtButton } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{
  tour: TwinRoamTour
  cameras: readonly TwinCamera[]
}>()

const emit = defineEmits<{ 'update:tour': [TwinRoamTour] }>()

/**
 * 获取视点的展示名称。
 * @param camera 目标视点
 */
function nameOf(camera: TwinCamera): string {
  return camera.name === '' ? '未命名视点' : camera.name
}

/** 当前轨迹中仍有效的有序站点列表。 */
const stops = computed(() =>
  props.tour.items
    .map((id) => props.cameras.find((camera) => camera.id === id))
    .filter((camera): camera is TwinCamera => camera !== undefined)
    .map((camera, order) => ({ camera, order, label: nameOf(camera) })),
)

/** 尚未加入轨迹的候选视点列表。 */
const rest = computed(() => {
  const picked = new Set(props.tour.items)
  return props.cameras.filter((camera) => !picked.has(camera.id))
})

/** 轨迹中指向已删除视点的条目数量。 */
const dangling = computed(() => props.tour.items.length - stops.value.length)

/**
 * 更新漫游轨迹的站点标识列表。
 * @param items 新的站点标识列表
 */
function write(items: string[]): void {
  emit('update:tour', { ...props.tour, items })
}

/**
 * 将指定视点追加到轨迹末尾。
 * @param id 待添加的视点标识
 */
function add(id: string): void {
  if (props.tour.items.includes(id)) return
  write([...props.tour.items, id])
}

/**
 * 将指定视点移出轨迹。
 * @param id 待移除的视点标识
 */
function remove(id: string): void {
  write(props.tour.items.filter((item) => item !== id))
}

/**
 * 调整有效站点在轨迹中的顺序。
 * @param order 有效站点序号
 * @param delta 移动偏移量（-1 上移，1 下移）
 */
function move(order: number, delta: number): void {
  const items = [...props.tour.items]
  const live = items
    .map((id, index) => ({ id, index }))
    .filter((entry) => props.cameras.some((camera) => camera.id === entry.id))
  const from = live[order]
  const to = live[order + delta]
  if (from === undefined || to === undefined) return
  items[from.index] = to.id
  items[to.index] = from.id
  write(items)
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <ol v-if="stops.length > 0" class="flex flex-col gap-1">
      <li
        v-for="stop in stops"
        :key="stop.camera.id"
        class="flex min-w-0 items-center gap-1.5 rounded-sm border border-border-subtle px-2 py-1"
      >
        <span class="text-3xs text-text-disabled">{{ stop.order + 1 }}</span>
        <span class="min-w-0 flex-1 truncate text-xs">{{ stop.label }}</span>
        <DtButton
          variant="ghost"
          size="sm"
          icon="chevron-up"
          :disabled="stop.order <= 0"
          :aria-label="`上移 ${stop.label}`"
          @click="move(stop.order, -1)"
        />
        <DtButton
          variant="ghost"
          size="sm"
          icon="chevron-down"
          :disabled="stop.order >= stops.length - 1"
          :aria-label="`下移 ${stop.label}`"
          @click="move(stop.order, 1)"
        />
        <DtButton
          variant="ghost"
          size="sm"
          icon="close"
          :aria-label="`移出 ${stop.label}`"
          @click="remove(stop.camera.id)"
        />
      </li>
    </ol>

    <p v-else class="text-xs text-text-disabled">
      尚未配置轨迹，请添加视点。漫游将按列表顺序依次切换视角。
    </p>

    <div v-if="rest.length > 0" class="flex flex-wrap gap-1">
      <DtButton
        v-for="camera in rest"
        :key="camera.id"
        variant="soft"
        size="sm"
        icon="plus"
        @click="add(camera.id)"
      >
        {{ nameOf(camera) }}
      </DtButton>
    </div>

    <p v-if="dangling > 0" class="text-xs text-state-warning">
      轨迹中有 {{ dangling }} 个视点已删除，漫游时将自动跳过。
    </p>
  </div>
</template>
