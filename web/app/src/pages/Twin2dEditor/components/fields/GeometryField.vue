<script setup lang="ts">
/**
 * @fileoverview SVG 几何形状字段编辑器，支持路径、矩形、椭圆、线段与折线配置及画布取点请求。
 */
import { TWIN_2D_SHAPE_KINDS, TWIN_2D_VEC_COORDS } from '@dt/twin2d'
import type { Twin2dShape, Twin2dShapeKind, Twin2dVecCoord } from '@dt/twin2d'
import type { DtNumberRange } from '@dt/contracts'
import { DtButton, DtCheckbox, DtInput, DtNumberInput, DtSelect } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import {
  twin2dParsePoints,
  twin2dPointsPath,
  twin2dPointsText,
} from '../../scripts/shapeText'
import type { Twin2dPointSeq } from '../../scripts/shapeText'

/** 取点能落到哪两种几何上。 */
type Twin2dPickTarget = 'poly' | 'path'

const props = defineProps<{
  modelValue: Twin2dShape
  /**
   * vec 的坐标口径；不给就不摆这一档——引脚符号的几何恒按 `unit` 画
   * （`buildPinViews` 拿 `marker.length` 当盒边长）。
   */
  coord?: Twin2dVecCoord
  /** 画布取点回调传入的点序列。 */
  picked?: Twin2dPointSeq | null
  /** 是否允许发起画布取点。 */
  canPick?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [Twin2dShape]
  'update:coord': [Twin2dVecCoord]
  /** 请求进入取点模式；画布怎么接由装配层定。 */
  pick: [target: Twin2dPickTarget]
  /** 请求退出取点模式。 */
  pickEnd: []
  blur: []
}>()

const MIN_POINTS = 2 // 折线最少顶点数

const PX_SPAN = 24 // 像素模式下新几何默认尺寸

const UNIT_STEP = 0.05 // 归一模式下数字输入步长

const EMPTY_PATH_HINT = '必填：空路径会在存盘时被整段丢掉' // 路径为空提示

const FEW_POINTS_HINT = '至少两个点，不然这一段几何会在存盘时被整段丢掉' // 折线点数不足提示

// 几何类型名称映射
const KIND_LABELS: Readonly<Record<Twin2dShapeKind, string>> = {
  path: '路径',
  rect: '矩形',
  ellipse: '椭圆',
  line: '线段',
  poly: '折线',
}

// 坐标口径名称映射
const COORD_LABELS: Readonly<Record<Twin2dVecCoord, string>> = {
  unit: '归一（本图元盒的 0..1）',
  px: '设计像素',
}

// 几何类型下拉选项
const KIND_OPTIONS = TWIN_2D_SHAPE_KINDS.map((value) => ({
  value,
  label: KIND_LABELS[value],
}))

// 坐标口径下拉选项
const COORD_OPTIONS = TWIN_2D_VEC_COORDS.map((value) => ({
  value,
  label: COORD_LABELS[value],
}))

/** 一格数字框：读写用的键、标签，以及它属于哪一类取值域。 */
interface Twin2dNumCell {
  key: string
  label: string
  role: 'pos' | 'size' | 'radius'
}

/** 三种「一组数就说得清」的几何各自的格子；路径与折线另有编辑面。 */
const NUM_CELLS: Readonly<Record<string, readonly Twin2dNumCell[]>> = {
  rect: [
    { key: 'x', label: '左上 X', role: 'pos' },
    { key: 'y', label: '左上 Y', role: 'pos' },
    { key: 'w', label: '宽', role: 'size' },
    { key: 'h', label: '高', role: 'size' },
    { key: 'rx', label: '圆角', role: 'radius' },
  ],
  ellipse: [
    { key: 'cx', label: '圆心 X', role: 'pos' },
    { key: 'cy', label: '圆心 Y', role: 'pos' },
    { key: 'rx', label: '横半径', role: 'size' },
    { key: 'ry', label: '纵半径', role: 'size' },
  ],
  line: [
    { key: 'x1', label: '起点 X', role: 'pos' },
    { key: 'y1', label: '起点 Y', role: 'pos' },
    { key: 'x2', label: '终点 X', role: 'pos' },
    { key: 'y2', label: '终点 Y', role: 'pos' },
  ],
}

/** 这一档没有数字格子；不每次现造一个空表，免得下游白重画。 */
const NO_CELLS: readonly Twin2dNumCell[] = Object.freeze([])

/** 折线点框里的原文；文档里存的是它解析之后的样子。 */
const pointsText = ref('')

/** 焦点还在折线点框里；只在用户正手敲折线点时不拿文档值覆盖，避免影响几何切换与画布取点回显。 */
const pointsFocused = ref(false)

const isPx = computed(() => props.coord === 'px')

const step = computed(() => (isPx.value ? 1 : UNIT_STEP))

/** 像素档才标单位；归一档标了反而像是「0.5 像素」。 */
const numUnit = computed<string | undefined>(() =>
  isPx.value ? 'px' : undefined,
)

const coordKind = computed<Twin2dVecCoord | null>(() => props.coord ?? null)

const pathShape = computed(() => {
  const shape = props.modelValue
  return shape.kind === 'path' ? shape : null
})

const polyShape = computed(() => {
  const shape = props.modelValue
  return shape.kind === 'poly' ? shape : null
})

const cells = computed<readonly Twin2dNumCell[]>(
  () => NUM_CELLS[props.modelValue.kind] ?? NO_CELLS,
)

/** 当前几何摊平成「键 → 数」；路径与折线摊出来是空的。 */
const numbers = computed<Readonly<Record<string, number>>>(() => {
  const shape = props.modelValue
  if (shape.kind === 'rect') {
    return { x: shape.x, y: shape.y, w: shape.w, h: shape.h, rx: shape.rx }
  }
  if (shape.kind === 'ellipse') {
    return { cx: shape.cx, cy: shape.cy, rx: shape.rx, ry: shape.ry }
  }
  if (shape.kind === 'line') {
    return { x1: shape.x1, y1: shape.y1, x2: shape.x2, y2: shape.y2 }
  }
  return {}
})

/**
 * 一格的取值域：位置可正可负，尺寸不许落到 0（0 宽的形状什么都不画），圆角可以是 0。
 * @param role 这一格属于哪一类
 */
function rangeOf(role: Twin2dNumCell['role']): DtNumberRange {
  if (role === 'pos') return { step: step.value }
  return { min: role === 'size' ? step.value : 0, step: step.value }
}

/** 同步当前折线点到输入框文本。 */
function seed(): void {
  pointsText.value = twin2dPointsText(polyShape.value?.points ?? [])
}

watch(
  () => props.modelValue,
  () => {
    if (!pointsFocused.value) seed()
  },
  { immediate: true },
)

/** 标记折线点输入框进入聚焦状态。 */
function onPointsFocusIn(): void {
  pointsFocused.value = true
}

/** 结束折线点输入框聚焦并回填格式化点文本。 */
function onPointsFocusOut(): void {
  pointsFocused.value = false
  seed()
}

/** 通知父级当前字段组失焦。 */
function onFocusOut(): void {
  emit('blur')
}

const pathError = computed(() =>
  (pathShape.value?.d ?? ' ').trim() === '' ? EMPTY_PATH_HINT : '',
)

const pointsError = computed(() =>
  twin2dParsePoints(pointsText.value).length < MIN_POINTS
    ? FEW_POINTS_HINT
    : '',
)

/**
 * 一档新几何：取值是**看得见**的初值，不是归一化缺省——0 宽的矩形与空路径都等于
 * 什么都没画，用户只会以为换档没生效。
 * @param kind 目标几何
 * @param span 这一档坐标口径下的「整只盒」有多长
 */
function blankShape(kind: Twin2dShapeKind, span: number): Twin2dShape {
  const half = span / 2
  const points: readonly (readonly [number, number])[] = [
    [0, span],
    [half, 0],
    [span, span],
  ]
  switch (kind) {
    case 'rect':
      return { kind, x: 0, y: 0, w: span, h: span, rx: 0 }
    case 'ellipse':
      return { kind, cx: half, cy: half, rx: half, ry: half }
    case 'line':
      return { kind, x1: 0, y1: half, x2: span, y2: half }
    case 'poly':
      return { kind, points, closed: true }
    default:
      return {
        kind: 'path',
        d: twin2dPointsPath([
          [0, 0],
          [span, span],
        ]),
      }
  }
}

/**
 * 切换几何形状类型并生成默认几何参数。
 * @param next 目标几何类型字符串
 */
function writeKind(next: string): void {
  const kind = TWIN_2D_SHAPE_KINDS.find((item) => item === next)
  if (kind === undefined || kind === props.modelValue.kind) return
  emit('update:modelValue', blankShape(kind, isPx.value ? PX_SPAN : 1))
}

/**
 * 切换几何坐标口径。
 * @param next 目标坐标口径字符串
 */
function writeCoord(next: string): void {
  const coord = TWIN_2D_VEC_COORDS.find((item) => item === next)
  if (coord === undefined || coord === props.coord) return
  emit('update:coord', coord)
}

/**
 * 更新当前几何的单个数值属性。
 * @param key 属性键名
 * @param raw 输入数值
 */
function writeNumber(key: string, raw: number | undefined): void {
  if (raw === undefined) return
  const shape = props.modelValue
  const at: Readonly<Record<string, number>> = { ...numbers.value, [key]: raw }
  /**
   * 读取字段最新值，缺失时回退原值。
   * @param cell 字段键名
   * @param was 字段原值
   */
  const got = (cell: string, was: number): number => at[cell] ?? was
  if (shape.kind === 'rect') {
    emit('update:modelValue', {
      kind: 'rect',
      x: got('x', shape.x),
      y: got('y', shape.y),
      w: got('w', shape.w),
      h: got('h', shape.h),
      rx: got('rx', shape.rx),
    })
  } else if (shape.kind === 'ellipse') {
    emit('update:modelValue', {
      kind: 'ellipse',
      cx: got('cx', shape.cx),
      cy: got('cy', shape.cy),
      rx: got('rx', shape.rx),
      ry: got('ry', shape.ry),
    })
  } else if (shape.kind === 'line') {
    emit('update:modelValue', {
      kind: 'line',
      x1: got('x1', shape.x1),
      y1: got('y1', shape.y1),
      x2: got('x2', shape.x2),
      y2: got('y2', shape.y2),
    })
  }
}

/**
 * 更新路径几何的 d 字符串。
 * @param d SVG 路径数据
 */
function writePath(d: string): void {
  if (pathShape.value !== null) emit('update:modelValue', { kind: 'path', d })
}

/**
 * 更新折线几何的闭合状态。
 * @param closed 是否闭合
 */
function writeClosed(closed: boolean): void {
  const shape = polyShape.value
  if (shape !== null) {
    emit('update:modelValue', { kind: 'poly', points: shape.points, closed })
  }
}

/**
 * 解析折线点输入并在点数达标时更新几何。
 * @param raw 折线点原始文本
 */
function onPoints(raw: string): void {
  pointsText.value = raw
  const shape = polyShape.value
  const points = twin2dParsePoints(raw)
  if (shape === null || points.length < MIN_POINTS) return
  emit('update:modelValue', { kind: 'poly', points, closed: shape.closed })
}

const pickTarget = computed<Twin2dPickTarget | null>(() => {
  const kind = props.modelValue.kind
  if (props.canPick !== true) return null
  return kind === 'poly' || kind === 'path' ? kind : null
})

const pickedPoints = computed<Twin2dPointSeq | null>(() => props.picked ?? null)

const picking = computed(() => pickedPoints.value !== null)

const pickedCount = computed(() => pickedPoints.value?.length ?? 0)

/** 请求父级进入当前几何的画布取点模式。 */
function requestPick(): void {
  const target = pickTarget.value
  if (target !== null) emit('pick', target)
}

/**
 * 将画布取回的点序列写入当前折线或路径几何。
 * @param points 取点坐标序列
 */
function applyPicked(points: Twin2dPointSeq): void {
  const poly = polyShape.value
  if (poly !== null) {
    const kept = [...points]
    emit('update:modelValue', {
      kind: 'poly',
      points: kept,
      closed: poly.closed,
    })
    return
  }
  if (pathShape.value !== null) {
    emit('update:modelValue', { kind: 'path', d: twin2dPointsPath(points) })
  }
}

watch(
  () => props.picked,
  (points) => {
    if (points === null || points === undefined) {
      emit('blur')
      return
    }
    if (points.length >= MIN_POINTS) applyPicked(points)
  },
)
</script>

<template>
  <div class="flex flex-col gap-2" @focusout="onFocusOut">
    <DtSelect
      :model-value="modelValue.kind"
      :options="KIND_OPTIONS"
      label="几何"
      size="sm"
      data-test="geometry-kind"
      @update:model-value="writeKind"
    />

    <div v-if="coordKind !== null" class="flex flex-col gap-1">
      <DtSelect
        :model-value="coordKind"
        :options="COORD_OPTIONS"
        label="坐标口径"
        size="sm"
        data-test="geometry-coord"
        @update:model-value="writeCoord"
      />
      <p class="text-xs text-text-disabled" data-test="geometry-coord-hint">
        换的是坐标系、不是数：0.5 在归一档是盒的中点，在像素档是半个像素。
      </p>
    </div>

    <DtInput
      v-if="pathShape !== null"
      :model-value="pathShape.d"
      label="路径 d"
      placeholder="M 0 0 L 24 24"
      size="sm"
      :error="pathError"
      data-test="geometry-d"
      @update:model-value="writePath"
    />

    <div v-if="cells.length > 0" class="grid grid-cols-2 gap-1.5">
      <DtNumberInput
        v-for="cell in cells"
        :key="cell.key"
        :model-value="numbers[cell.key] ?? 0"
        :range="rangeOf(cell.role)"
        :label="cell.label"
        :unit="numUnit"
        size="sm"
        :steppers="false"
        :data-test="`geometry-${cell.key}`"
        @update:model-value="writeNumber(cell.key, $event)"
      />
    </div>

    <template v-if="polyShape !== null">
      <DtInput
        :model-value="pointsText"
        label="折线点"
        placeholder="0,0 12,0 12,12"
        size="sm"
        :error="pointsError"
        data-test="geometry-points"
        @update:model-value="onPoints"
        @focusin="onPointsFocusIn"
        @focusout="onPointsFocusOut"
      />
      <DtCheckbox
        :model-value="polyShape.closed"
        label="闭合（首尾连起来）"
        data-test="geometry-closed"
        @update:model-value="writeClosed"
      />
    </template>

    <div v-if="pickTarget !== null" class="flex flex-col gap-1">
      <DtButton
        v-if="!picking"
        size="sm"
        variant="soft"
        intent="neutral"
        icon="square-mouse-pointer"
        block
        data-test="geometry-pick"
        @click="requestPick"
      >
        在画布上取点
      </DtButton>
      <DtButton
        v-else
        size="sm"
        variant="soft"
        intent="primary"
        icon="check"
        block
        data-test="geometry-pick-end"
        @click="emit('pickEnd')"
      >
        结束取点（已取 {{ pickedCount }} 点）
      </DtButton>
      <p
        v-if="picking && pickedCount < MIN_POINTS"
        class="text-xs text-text-disabled"
        data-test="geometry-pick-hint"
      >
        在画布上点两下以上；点序列会直接写进这一段几何。
      </p>
    </div>
  </div>
</template>
