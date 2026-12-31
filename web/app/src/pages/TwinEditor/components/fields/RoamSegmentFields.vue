<script setup lang="ts">
/**
 * @fileoverview 漫游路径逐段时长配置组件，支持为单个航段覆盖飞行时长与到站停留时长。
 */
import {
  buildRoamSegments,
  type TwinCamera,
  type TwinRoamTour,
  type TwinRoamTourSegment,
} from '@dt/twin-config'
import { DtEmpty, DtHelpTip, DtNumberInput } from '@dt/ui'
import { computed } from 'vue'

import {
  ROAM_SECONDS_STEP,
  roamMsOrNull,
  roamSeconds,
  roamSecondsOrUndefined,
} from '../../scripts/roamTiming'

const props = defineProps<{
  tour: TwinRoamTour
  cameras: readonly TwinCamera[]
  /** 飞行时长上限（秒）。 */
  maxFlySeconds: number
  /** 到站停留时长上限（秒）。 */
  maxHoldSeconds: number
}>()

const emit = defineEmits<{ 'update:tour': [TwinRoamTour] }>()

const flyRange = computed(() => ({
  min: 0,
  max: props.maxFlySeconds,
  step: ROAM_SECONDS_STEP,
}))
const holdRange = computed(() => ({
  min: 0,
  max: props.maxHoldSeconds,
  step: ROAM_SECONDS_STEP,
}))

/**
 * 获取视点标识对应的显示名称。
 * @param id 视点标识
 */
function nameOf(id: string): string {
  const camera = props.cameras.find((item) => item.id === id)
  if (camera === undefined) return id
  return camera.name === '' ? '未命名视点' : camera.name
}

/** 按漫游航段顺序生成的配置行列表。 */
const rows = computed(() =>
  buildRoamSegments(props.cameras, props.tour).map((segment, index) => {
    const override = props.tour.segmentSettings[segment.fromId] ?? null
    return {
      key: `${index}:${segment.fromId}`,
      id: segment.fromId,
      title: `${nameOf(segment.fromId)} → ${nameOf(segment.toId)}`,
      flySeconds: roamSecondsOrUndefined(override?.segmentMs ?? null),
      holdSeconds: roamSecondsOrUndefined(override?.pauseMs ?? null),
    }
  }),
)

const flyHint = computed(() => `${roamSeconds(props.tour.segmentMs)} 秒`)
const holdHint = computed(() => `${roamSeconds(props.tour.pauseMs)} 秒`)

/**
 * 更新指定航段的覆盖配置，两项均为空时移除覆盖项。
 * @param id 航段起点视点标识
 * @param patch 需要合并的时长覆盖字段
 */
function writeOverride(id: string, patch: Partial<TwinRoamTourSegment>): void {
  const current = props.tour.segmentSettings[id] ?? {
    segmentMs: null,
    pauseMs: null,
  }
  const next = { ...current, ...patch }
  const segmentSettings = { ...props.tour.segmentSettings }
  if (next.segmentMs === null && next.pauseMs === null)
    delete segmentSettings[id]
  else segmentSettings[id] = next
  emit('update:tour', { ...props.tour, segmentSettings })
}

/**
 * 更新指定航段的飞行时长覆盖值。
 * @param id 航段起点视点标识
 * @param seconds 飞行时长（秒），空值表示沿用全局设置
 */
function writeFly(id: string, seconds: number | undefined): void {
  writeOverride(id, { segmentMs: roamMsOrNull(seconds) })
}

/**
 * 更新指定航段的到站停留时长覆盖值。
 * @param id 航段起点视点标识
 * @param seconds 停留时长（秒），空值表示沿用全局设置
 */
function writeHold(id: string, seconds: number | undefined): void {
  writeOverride(id, { pauseMs: roamMsOrNull(seconds) })
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <DtEmpty
      v-if="rows.length === 0"
      size="inline"
      title="至少添加两个站点后才能配置漫游路径。"
    />
    <div
      v-for="row in rows"
      :key="row.key"
      class="flex flex-col gap-1.5 rounded-sm border border-border-subtle px-2 py-1.5"
    >
      <span class="truncate text-xs text-text-secondary">{{ row.title }}</span>
      <div class="flex gap-1.5">
        <DtNumberInput
          :model-value="row.flySeconds"
          :range="flyRange"
          label="飞行时长（秒）"
          size="sm"
          :steppers="false"
          @update:model-value="writeFly(row.id, $event)"
        >
          <template #label-extra>
            <DtHelpTip
              :label="`${row.title} 飞行时长说明`"
              :text="`此行控制从起点飞至终点的时间。留空沿用全局的 ${flyHint}，设为 0 秒则直接切换。`"
            />
          </template>
        </DtNumberInput>
        <DtNumberInput
          :model-value="row.holdSeconds"
          :range="holdRange"
          label="到站停留（秒）"
          size="sm"
          :steppers="false"
          @update:model-value="writeHold(row.id, $event)"
        >
          <template #label-extra>
            <DtHelpTip
              :label="`${row.title} 到站停留说明`"
              :text="`此行设置到达终点后的停留时间。留空沿用全局的 ${holdHint}，设为 0 秒则立即继续。`"
            />
          </template>
        </DtNumberInput>
      </div>
    </div>
  </div>
</template>
