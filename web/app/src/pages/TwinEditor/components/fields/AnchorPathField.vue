<script setup lang="ts">
/** @fileoverview 能量流路径编辑器，支持锚点增删与顺序调整。 */
import type { TwinAnchor } from '@dt/twin-config'
import { DtButton, DtEmpty, DtNotice, DtSelect, DtIconButton } from '@dt/ui'
import { computed, ref } from 'vue'

const props = defineProps<{
  modelValue: readonly string[]
  anchors: readonly TwinAnchor[]
}>()

const emit = defineEmits<{ 'update:modelValue': [string[]] }>()

/** 待添加到路径的锚点 id。 */
const pending = ref('')

/**
 * 获取锚点的显示名称。
 * @param anchor 锚点配置
 * @param index 锚点序号
 */
function nameOf(anchor: TwinAnchor, index: number): string {
  const name = anchor.name.trim()
  return name === '' ? `锚点 ${index + 1}` : name
}

const anchorOptions = computed(() =>
  props.anchors.map((anchor, index) => ({
    value: anchor.id,
    label: nameOf(anchor, index),
  })),
)

const picked = computed(() => {
  const chosen = anchorOptions.value.find(
    (option) => option.value === pending.value,
  )
  return chosen?.value ?? anchorOptions.value[0]?.value ?? ''
})

/** 路径节点视图项。 */
interface PathStop {
  /** 唯一行键。 */
  key: string
  index: number
  label: string
  missing: boolean
}

const stops = computed<PathStop[]>(() =>
  props.modelValue.map((id, index) => {
    const at = props.anchors.findIndex((anchor) => anchor.id === id)
    const anchor = props.anchors[at]
    return {
      key: `${id}@${index}`,
      index,
      label: anchor === undefined ? `找不到锚点 ${id}` : nameOf(anchor, at),
      missing: anchor === undefined,
    }
  }),
)

/** 有效且不与前一项连续重复的锚点数。 */
const resolved = computed(() => {
  let count = 0
  let previous: string | null = null
  for (const [index, id] of props.modelValue.entries()) {
    if (stops.value[index]?.missing !== false || id === previous) continue
    count += 1
    previous = id
  }
  return count
})

/**
 * 提交更新后的锚点路径列表。
 * @param next 新的锚点 id 列表
 */
function write(next: string[]): void {
  emit('update:modelValue', next)
}

/** 追加当前选中的锚点到路径末尾。 */
function add(): void {
  if (picked.value === '') return
  write([...props.modelValue, picked.value])
}

/**
 * 移除指定位置的路径点。
 * @param index 待移除位置索引
 */
function removeAt(index: number): void {
  write(props.modelValue.filter((_, at) => at !== index))
}

/**
 * 按偏移量移动指定路径点。
 * @param index 当前位置索引
 * @param delta 移动偏移量
 */
function move(index: number, delta: number): void {
  const to = index + delta
  const next = [...props.modelValue]
  const moved = next[index]
  if (to < 0 || to >= next.length || moved === undefined) return
  next.splice(index, 1)
  next.splice(to, 0, moved)
  write(next)
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div
      v-for="stop in stops"
      :key="stop.key"
      class="flex items-center gap-1 rounded border border-border-subtle bg-surface-sunken px-1.5 py-1"
    >
      <span class="w-4 shrink-0 text-center text-xs text-text-disabled">
        {{ stop.index + 1 }}
      </span>
      <span
        class="min-w-0 flex-1 truncate text-xs"
        :class="stop.missing ? 'text-state-danger' : 'text-text-primary'"
      >
        {{ stop.label }}
      </span>
      <DtButton
        size="xs"
        variant="ghost"
        intent="neutral"
        icon="arrow-up"
        :disabled="stop.index === 0"
        aria-label="上移路径点"
        title="上移路径点"
        @click="move(stop.index, -1)"
      />
      <DtButton
        size="xs"
        variant="ghost"
        intent="neutral"
        icon="arrow-down"
        :disabled="stop.index === stops.length - 1"
        aria-label="下移路径点"
        title="下移路径点"
        @click="move(stop.index, 1)"
      />
      <DtButton
        size="xs"
        variant="ghost"
        intent="danger"
        icon="trash"
        aria-label="移除路径点"
        title="移除路径点"
        @click="removeAt(stop.index)"
      />
    </div>

    <DtEmpty
      v-if="anchors.length === 0"
      size="inline"
      title="请先在场景中添加锚点，再配置能量流路径。"
    />
    <div v-else class="grid grid-cols-[minmax(0,1fr)_auto] gap-1.5">
      <DtSelect
        :model-value="picked"
        :options="anchorOptions"
        aria-label="要添加的锚点"
        size="sm"
        @update:model-value="pending = $event"
      />
      <DtIconButton
        variant="soft"
        size="sm"
        intent="primary"
        icon="plus"
        label="添加"
        @click="add"
      />
    </div>

    <DtNotice v-if="resolved < 2" intent="warning" icon="alert-triangle">
      可用路径点不足，无法绘制能量流。请至少配置两个有效路径点。
    </DtNotice>
    <p class="text-xs text-text-disabled">
      同一个锚点可以重复出现（往返、回环都靠它）。
    </p>
  </div>
</template>
