<script setup lang="ts">
/**
 * @fileoverview 图标手绘绘制项列表编辑组件，支持添加、删除、重排绘制项并配置几何、填充与描边。
 */
import type { Twin2dDrawPart, Twin2dPaint, Twin2dShape } from '@dt/twin2d'
import { DtButton } from '@dt/ui'

import { useKeyedObjectRows } from '@/composables/useKeyedObjectRows'

import GeometryField from '../../fields/GeometryField.vue'
import StrokePassList from '../../fields/StrokePassList.vue'
import PaintField from './PaintField.vue'

const props = defineProps<{
  modelValue: readonly Twin2dDrawPart[]
  span?: number
}>()
const { rows, keepKey, removeKey } = useKeyedObjectRows(() => props.modelValue)

const emit = defineEmits<{
  'update:modelValue': [readonly Twin2dDrawPart[]]
  blur: []
}>()

const DEFAULT_SPAN = 48 // 默认画幅边长
const NEW_WIDTH = 2 // 新建绘制项默认线宽
const EMPTY = '一笔都没有：这个手绘图标会在存盘时整个落回「不画图标」' // 空列表提示文案
// 几何坐标单位提示文案
const COORD_HINT =
  '坐标是 viewBox 像素；换形状那一下给的是 0..1 的小图形，记得调大'

/**
 * 发出更新后的绘制项列表。
 * @param next 新的绘制项列表
 */
function write(next: readonly Twin2dDrawPart[]): void {
  emit('update:modelValue', next)
}

/**
 * 更新指定位置的绘制项。
 * @param seat 绘制项索引
 * @param patch 需要更新的字段
 */
function patchPart(seat: number, patch: Partial<Twin2dDrawPart>): void {
  write(
    props.modelValue.map((part, order) =>
      order === seat ? keepKey(seat, { ...part, ...patch }) : part,
    ),
  )
}

/**
 * 生成默认的新绘制项。
 * @param span 画幅边长
 */
function blankPart(span: number): Twin2dDrawPart {
  const half = span / 2
  return {
    shape: { kind: 'line', x1: 0, y1: half, x2: span, y2: half },
    fill: { kind: 'none' },
    strokes: [
      {
        id: 'draw-stroke',
        width: NEW_WIDTH,
        color: 'currentColor',
        dash: [],
        cap: 'round',
        join: 'round',
        opacity: 1,
        nonScaling: false,
      },
    ],
  }
}

/** 在列表末尾新增一项默认绘制项。 */
function addPart(): void {
  write([...props.modelValue, blankPart(props.span ?? DEFAULT_SPAN)])
}

/**
 * 移除指定位置的绘制项。
 * @param seat 绘制项索引
 */
function removePart(seat: number): void {
  removeKey(seat)
  write(props.modelValue.filter((_, order) => order !== seat))
}

/**
 * 将指定绘制项与相邻项交换位置。
 * @param seat 绘制项索引
 * @param up 是否向前移动
 */
function movePart(seat: number, up: boolean): void {
  const other = up ? seat - 1 : seat + 1
  const list = props.modelValue
  if (other < 0 || other >= list.length) return
  write(
    list.map((part, order) => {
      if (order === seat) return list[other] ?? part
      return order === other ? (list[seat] ?? part) : part
    }),
  )
}

/**
 * 更新指定绘制项的几何形状。
 * @param seat 绘制项索引
 * @param shape 新的几何形状
 */
function writeShape(seat: number, shape: Twin2dShape): void {
  patchPart(seat, { shape })
}

/**
 * 更新指定绘制项的填充配置。
 * @param seat 绘制项索引
 * @param fill 新的填充配置
 */
function writeFill(seat: number, fill: Twin2dPaint): void {
  patchPart(seat, { fill })
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <p
      v-if="modelValue.length === 0"
      class="text-xs text-state-danger"
      data-test="draw-empty"
    >
      {{ EMPTY }}
    </p>

    <div
      v-for="({ item: part, key }, seat) in rows"
      :key="key"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`draw-part-${seat}`"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          第 {{ seat + 1 }} 笔
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-up"
          :disabled="seat === 0"
          aria-label="上移这一笔"
          title="上移这一笔"
          :data-test="`draw-up-${seat}`"
          @click="movePart(seat, true)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-down"
          :disabled="seat === modelValue.length - 1"
          aria-label="下移这一笔"
          title="下移这一笔"
          :data-test="`draw-down-${seat}`"
          @click="movePart(seat, false)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除绘制项"
          title="删除绘制项"
          :data-test="`draw-remove-${seat}`"
          @click="removePart(seat)"
        />
      </div>

      <GeometryField
        :model-value="part.shape"
        :data-test="`draw-shape-${seat}`"
        @update:model-value="writeShape(seat, $event)"
      />
      <p class="text-xs text-text-disabled">{{ COORD_HINT }}</p>

      <PaintField
        :model-value="part.fill"
        label="填充"
        :data-test="`draw-fill-${seat}`"
        @update:model-value="writeFill(seat, $event)"
      />

      <StrokePassList
        :model-value="part.strokes"
        hint="未配置描边时，使用 SVG 默认线宽 1 px。"
        :data-test="`draw-strokes-${seat}`"
        @update:model-value="patchPart(seat, { strokes: $event })"
      />
    </div>

    <DtButton
      size="sm"
      variant="soft"
      intent="neutral"
      icon="plus"
      block
      data-test="draw-add"
      @click="addPart"
    >
      加一笔
    </DtButton>
  </div>
</template>
