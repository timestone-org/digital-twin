<script setup lang="ts">
/**
 * @fileoverview 派生槽算式递归编辑器，支持七种算子配置、层级上限校验与空值提示。
 */
import { TWIN_2D_EXPR_KINDS, TWIN_2D_MAX_EXPR_DEPTH } from '@dt/twin2d'
import type { Twin2dExpr, Twin2dExprKind } from '@dt/twin2d'
import {
  DtButton,
  DtInput,
  DtNumberInput,
  DtSelect,
  DtIconButton,
} from '@dt/ui'
import { computed } from 'vue'

import { useKeyedObjectRows } from '@/composables/useKeyedObjectRows'

/** 比值算式分支类型。 */
type RatioExpr = Extract<Twin2dExpr, { kind: 'ratio' }>
/** 缩放算式分支类型。 */
type ScaleExpr = Extract<Twin2dExpr, { kind: 'scale' }>

const props = defineProps<{
  modelValue: Twin2dExpr | null
  /** 这一层在算式里的深度，根是 0；递归时逐层加一。 */
  depth?: number
}>()

const emit = defineEmits<{
  'update:modelValue': [Twin2dExpr]
  blur: []
}>()

const LEAF_KINDS: readonly Twin2dExprKind[] = ['slot', 'lit'] // 最深层允许的叶子算子

const PERCENT_SCALE = 100 // 新建比值算式的默认倍数

// 第三层嵌套提示文案
const LEAF_HINT =
  '表达式最多嵌套 3 层。当前层仅支持槽位或常量，继续嵌套会导致整个表达式在保存时被移除。'

// 超过最大嵌套层数提示文案
const DEEP_HINT =
  '表达式已超过 3 层嵌套上限。请在上一层移除当前项，否则保存时将移除整个表达式。'

// 分母非正数说明文案
const DEN_HINT =
  '分母小于或等于 0 时返回空值，以区分设备未运行和效率为零两种情况。'

const DEN_ZERO = '分母为非正数常量，此表达式将始终返回空值。' // 分母常量非正错误文案

const EMPTY_SLOT = '请输入槽位标识，否则保存时将移除此表达式。' // 槽键为空错误文案

const LAST_ARG = '请至少保留一项，否则保存时将移除此表达式。' // 列表算子至少保留一项提示

// 算子名称映射
const KIND_LABELS: Readonly<Record<Twin2dExprKind, string>> = {
  slot: '引用槽位',
  lit: '固定值',
  first: '取第一个有值的',
  ratio: '比值（分子 ÷ 分母 × 倍数）',
  sum: '求和',
  scale: '乘一个倍数',
  join: '拼接成文本',
}

// 算子说明文案映射
const KIND_HELP: Readonly<Record<Twin2dExprKind, string>> = {
  slot: '填写当前节点的槽键以引用读数。数值 0 会保留，文本型读数可用于拼接。',
  lit: '固定数值可参与计算；固定文本可用于拼接。选择文本后，数字字符也按文本处理。',
  first:
    '从上到下取第一个有值的结果。主测点缺值时可回退到下一项，主测点读数为 0 时直接采用 0。',
  ratio:
    '用分子除以分母，再乘以倍数。例如 30 ÷ 60 × 100 得到 50。分母必须大于 0，两项都需要数值。',
  sum: '所有项都有数值时才给出总和。任何一项缺值或为文本，整条结果留空。',
  scale:
    '将数值乘以固定系数。例如千瓦读数乘以 1000 得到瓦数。缺值或文本会使结果留空。',
  join: '按顺序用分隔符连接有值的项目，跳过缺项。直接引用的槽位保留自己的显示精度和单位。',
}

const NO_ARGS: readonly Twin2dExpr[] = Object.freeze([]) // 复用的空参数列表

const level = computed(() => props.depth ?? 0)

const tooDeep = computed(() => level.value >= TWIN_2D_MAX_EXPR_DEPTH)

const leafOnly = computed(() => level.value === TWIN_2D_MAX_EXPR_DEPTH - 1)

/**
 * 判断算子类型是否为叶子节点算子。
 * @param kind 算子类型
 */
function isLeaf(kind: Twin2dExprKind): boolean {
  return LEAF_KINDS.some((item) => item === kind)
}

const kindOptions = computed(() =>
  TWIN_2D_EXPR_KINDS.map((value) => ({
    value,
    label: KIND_LABELS[value],
    disabled: leafOnly.value && !isLeaf(value),
  })),
)

const slotKey = computed<string | null>(() => {
  const expr = props.modelValue
  return expr?.kind === 'slot' ? expr.slot : null
})

const litValue = computed<number | string | null>(() => {
  const expr = props.modelValue
  return expr?.kind === 'lit' ? expr.value : null
})

const litIsText = computed(() => typeof litValue.value === 'string')

const ratio = computed<RatioExpr | null>(() => {
  const expr = props.modelValue
  return expr?.kind === 'ratio' ? expr : null
})

const scale = computed<ScaleExpr | null>(() => {
  const expr = props.modelValue
  return expr?.kind === 'scale' ? expr : null
})

const args = computed<readonly Twin2dExpr[]>(() => {
  const expr = props.modelValue
  if (expr === null) return NO_ARGS
  if (expr.kind === 'first' || expr.kind === 'sum' || expr.kind === 'join') {
    return expr.of
  }
  return NO_ARGS
})
const {
  rows: argRows,
  keepKey,
  removeKey,
} = useKeyedObjectRows(() => args.value)

const joinSep = computed<string | null>(() => {
  const expr = props.modelValue
  return expr?.kind === 'join' ? expr.sep : null
})

const denZero = computed(() => {
  const den = ratio.value?.den
  return den?.kind === 'lit' && typeof den.value === 'number' && den.value <= 0
})

/**
 * 向上抛出更新后的算式。
 * @param next 新算式
 */
function write(next: Twin2dExpr): void {
  emit('update:modelValue', next)
}

/**
 * 按算子类型生成新算式，切换为复合算子时保留原算式作为首项。
 * @param kind 目标算子
 * @param from 当前算式
 */
function blankExpr(kind: Twin2dExprKind, from: Twin2dExpr | null): Twin2dExpr {
  const one: Twin2dExpr = from ?? { kind: 'lit', value: 0 }
  switch (kind) {
    case 'slot':
      return { kind, slot: '' }
    case 'first':
    case 'sum':
      return { kind, of: [one] }
    case 'join':
      return { kind, of: [one], sep: ' ' }
    case 'ratio':
      return {
        kind,
        num: one,
        den: { kind: 'lit', value: 1 },
        scale: PERCENT_SCALE,
      }
    case 'scale':
      return { kind, of: one, by: 1 }
    default:
      return { kind: 'lit', value: 0 }
  }
}

/**
 * 切换当前算式算子类型。
 * @param next 目标算子类型字符串
 */
function writeKind(next: string): void {
  const kind = TWIN_2D_EXPR_KINDS.find((item) => item === next)
  if (kind === undefined || kind === props.modelValue?.kind) return
  if (leafOnly.value && !isLeaf(kind)) return
  write(blankExpr(kind, props.modelValue))
}

/**
 * 更新槽位引用算式的槽键。
 * @param slot 槽位标识
 */
function writeSlot(slot: string): void {
  if (slotKey.value !== null) write({ kind: 'slot', slot })
}

/**
 * 切换常量算式为文本或数值模式。
 * @param on 是否切换为文本
 */
function writeLitText(on: boolean): void {
  if (litValue.value !== null) write({ kind: 'lit', value: on ? '' : 0 })
}

/**
 * 更新常量算式取值。
 * @param value 常量数值或文本
 */
function writeLit(value: number | string): void {
  if (litValue.value !== null) write({ kind: 'lit', value })
}

/**
 * 局部更新比值算式字段。
 * @param patch 要更新的比值字段
 */
function writeRatio(patch: Partial<Omit<RatioExpr, 'kind'>>): void {
  const at = ratio.value
  if (at !== null) write({ ...at, ...patch })
}

/**
 * 局部更新缩放算式字段。
 * @param patch 要更新的缩放字段
 */
function writeScale(patch: Partial<Omit<ScaleExpr, 'kind'>>): void {
  const at = scale.value
  if (at !== null) write({ ...at, ...patch })
}

/**
 * 写回列表型算式的参数数组。
 * @param of 新参数列表
 */
function writeArgs(of: readonly Twin2dExpr[]): void {
  const expr = props.modelValue
  if (expr === null) return
  if (expr.kind === 'first' || expr.kind === 'sum')
    write({ kind: expr.kind, of })
  else if (expr.kind === 'join') write({ kind: 'join', of, sep: expr.sep })
}

/**
 * 更新列表中指定位置的参数算式。
 * @param order 参数下标
 * @param next 新参数算式
 */
function patchArg(order: number, next: Twin2dExpr): void {
  writeArgs(
    args.value.map((item, seat) =>
      seat === order ? keepKey(order, next) : item,
    ),
  )
}

/** 向列表型算式末尾追加默认参数项。 */
function addArg(): void {
  writeArgs([...args.value, { kind: 'lit', value: 0 }])
}

/**
 * 删除列表中指定位置的参数项。
 * @param order 参数下标
 */
function removeArg(order: number): void {
  removeKey(order)
  writeArgs(args.value.filter((_, seat) => seat !== order))
}

/**
 * 更新拼接算式的分隔符。
 * @param sep 分隔符文本
 */
function writeSep(sep: string): void {
  const expr = props.modelValue
  if (expr?.kind === 'join') write({ kind: 'join', of: expr.of, sep })
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <p
      v-if="tooDeep"
      class="text-xs text-state-danger"
      data-test="expr-too-deep"
    >
      {{ DEEP_HINT }}
    </p>

    <template v-else-if="modelValue === null">
      <DtButton
        size="sm"
        variant="soft"
        intent="neutral"
        icon="plus"
        block
        data-test="expr-add"
        @click="write({ kind: 'lit', value: 0 })"
      >
        加一条算式
      </DtButton>
    </template>

    <template v-else>
      <DtSelect
        :model-value="modelValue.kind"
        :options="kindOptions"
        label="算子"
        :help="KIND_HELP[modelValue.kind]"
        size="sm"
        data-test="expr-kind"
        @update:model-value="writeKind"
      />

      <p
        v-if="leafOnly"
        class="text-xs text-text-disabled"
        data-test="expr-leaf-hint"
      >
        {{ LEAF_HINT }}
      </p>

      <DtInput
        v-if="slotKey !== null"
        :model-value="slotKey"
        label="槽键"
        placeholder="heat"
        size="sm"
        :error="slotKey.trim() === '' ? EMPTY_SLOT : ''"
        data-test="expr-slot"
        @update:model-value="writeSlot"
      />

      <template v-if="litValue !== null">
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          :pressed="litIsText"
          data-test="expr-lit-text"
          @click="writeLitText(!litIsText)"
        >
          当成文本
        </DtButton>
        <DtInput
          v-if="litIsText"
          :model-value="String(litValue)"
          label="固定文本"
          size="sm"
          data-test="expr-lit-string"
          @update:model-value="writeLit"
        />
        <DtNumberInput
          v-else
          :model-value="Number(litValue)"
          label="固定数值"
          size="sm"
          :steppers="false"
          data-test="expr-lit-number"
          @update:model-value="writeLit($event ?? 0)"
        />
      </template>

      <div v-if="ratio !== null" class="flex flex-col gap-1.5">
        <p class="text-xs text-text-secondary">分子</p>
        <ExprEditor
          :model-value="ratio.num"
          :depth="level + 1"
          @update:model-value="writeRatio({ num: $event })"
          @blur="emit('blur')"
        />
        <p class="text-xs text-text-secondary">分母</p>
        <ExprEditor
          :model-value="ratio.den"
          :depth="level + 1"
          @update:model-value="writeRatio({ den: $event })"
          @blur="emit('blur')"
        />
        <p
          class="text-xs"
          :class="denZero ? 'text-state-danger' : 'text-text-disabled'"
          data-test="expr-den-hint"
        >
          {{ denZero ? DEN_ZERO : DEN_HINT }}
        </p>
        <DtNumberInput
          :model-value="ratio.scale"
          label="倍数"
          size="sm"
          :steppers="false"
          hint="100 = 出百分数"
          data-test="expr-ratio-scale"
          @update:model-value="writeRatio({ scale: $event ?? 1 })"
        />
      </div>

      <div v-if="scale !== null" class="flex flex-col gap-1.5">
        <ExprEditor
          :model-value="scale.of"
          :depth="level + 1"
          @update:model-value="writeScale({ of: $event })"
          @blur="emit('blur')"
        />
        <DtNumberInput
          :model-value="scale.by"
          label="乘以"
          size="sm"
          :steppers="false"
          data-test="expr-scale-by"
          @update:model-value="writeScale({ by: $event ?? 1 })"
        />
      </div>

      <div
        v-for="({ item, key }, order) in argRows"
        :key="key"
        class="flex items-start gap-1"
        :data-test="`expr-arg-${order}`"
      >
        <ExprEditor
          class="min-w-0 flex-1"
          :model-value="item"
          :depth="level + 1"
          @update:model-value="patchArg(order, $event)"
          @blur="emit('blur')"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          :disabled="args.length <= 1"
          :aria-label="args.length <= 1 ? LAST_ARG : '删除当前项'"
          :title="args.length <= 1 ? LAST_ARG : '删除当前项'"
          :data-test="`expr-arg-remove-${order}`"
          @click="removeArg(order)"
        />
      </div>

      <DtIconButton
        v-if="args.length > 0"
        size="sm"
        variant="ghost"
        intent="neutral"
        data-test="expr-arg-add"
        icon="plus"
        label="加一项"
        @click="addArg"
      />

      <DtInput
        v-if="joinSep !== null"
        :model-value="joinSep"
        label="分隔符"
        placeholder="· "
        size="sm"
        hint="保留文本首尾空格。"
        data-test="expr-sep"
        @update:model-value="writeSep"
      />
    </template>
  </div>
</template>
