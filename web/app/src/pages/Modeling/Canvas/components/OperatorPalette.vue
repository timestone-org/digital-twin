<script setup lang="ts">
/** @fileoverview 检索并拖放计算算子，选择或拖放观察图型。 */
import type {
  ModelingCategory,
  ModelingObservationKind,
  ModelingOperator,
} from '@dt/contracts'
import {
  DtButton,
  DtEmpty,
  DtIcon,
  DtInput,
  DtSegmented,
  DtSelect,
  DtTag,
} from '@dt/ui'
import { computed, ref } from 'vue'

import { cardSizeOf, WIDE_CARD_SIZE } from '../scripts/nodeCardSize'
import {
  OBSERVER_KINDS,
  OBSERVER_LABELS,
  OBSERVER_REQUIREMENTS,
} from '../scripts/observerCatalog'
import {
  OBSERVATION_MIME,
  OPERATOR_MIME,
  WIDE_OPERATOR_MIME,
} from '../scripts/dragMime'
import {
  algorithmOptions,
  operatorSearchText,
} from '../scripts/modelPresentation'

const props = defineProps<{
  operators: readonly ModelingOperator[]
  isReadonly: boolean
}>()

const emit = defineEmits<{
  pickObserver: [kind: ModelingObservationKind]
  addOperator: [code: string]
}>()
const mode = ref('operators')
const paletteModes = [
  { value: 'operators', label: '算子' },
  { value: 'observations', label: `可视化（${OBSERVER_KINDS.length}）` },
]
const chartKeyword = ref('')
const chartKinds = computed(() => {
  const needle = chartKeyword.value.trim().toLowerCase()
  return OBSERVER_KINDS.filter((kind) =>
    [kind, OBSERVER_LABELS[kind], OBSERVER_REQUIREMENTS[kind]]
      .join(' ')
      .toLowerCase()
      .includes(needle),
  )
})

/**
 * 处理观察图型拖向画布的起始事件。
 * @param event 拖拽事件
 * @param kind 观察图型
 */
function onObserverDrag(event: DragEvent, kind: ModelingObservationKind): void {
  if (props.isReadonly || event.dataTransfer === null)
    return event.preventDefault()
  event.dataTransfer.setData(OBSERVATION_MIME, kind)
  event.dataTransfer.effectAllowed = 'copy'
}

// 算子分类中文显示名
const CATEGORY_LABELS: Record<string, string> = {
  source: '取数',
  preprocess: '预处理',
  feature: '特征',
  model: '模型',
  postprocess: '后处理',
  evaluate: '评估',
}
// 算子分类展示顺序
const CATEGORY_ORDER: readonly ModelingCategory[] = [
  'source',
  'preprocess',
  'feature',
  'model',
  'postprocess',
  'evaluate',
]

const keyword = ref('')
const category = ref('')
const visibleOperators = computed(() =>
  props.operators.filter((item) => item.code !== 'hvac_startup_source'),
)
const categoryOptions = computed(() => {
  const counts = new Map<string, number>()
  for (const item of visibleOperators.value)
    counts.set(item.category, (counts.get(item.category) ?? 0) + 1)
  return [
    { value: '', label: `全部分类（${visibleOperators.value.length}）` },
    ...[...counts.entries()]
      .sort((left, right) => rank(left[0]) - rank(right[0]))
      .map(([value, count]) => ({
        value,
        label: `${CATEGORY_LABELS[value] ?? value}（${count}）`,
      })),
  ]
})

const searchTexts = computed(
  () =>
    new Map(
      props.operators.map((operator) => [
        operator.code,
        operatorSearchText(operator),
      ]),
    ),
)
const algorithmCounts = computed(
  () =>
    new Map(
      props.operators.map((operator) => [
        operator.code,
        algorithmOptions(operator).length,
      ]),
    ),
)

const matched = computed(() => {
  const needle = keyword.value.trim().toLowerCase()
  return visibleOperators.value.filter(
    (item) =>
      (category.value === '' || item.category === category.value) &&
      (needle === '' ||
        (searchTexts.value.get(item.code) ?? '').includes(needle)),
  )
})

const groups = computed(() => {
  const byCategory = new Map<string, ModelingOperator[]>()
  for (const item of matched.value) {
    const bucket = byCategory.get(item.category) ?? []
    bucket.push(item)
    byCategory.set(item.category, bucket)
  }
  return [...byCategory.entries()]
    .sort((left, right) => rank(left[0]) - rank(right[0]))
    .map(([category, items]) => ({
      category,
      label: CATEGORY_LABELS[category] ?? category,
      items,
    }))
})

/**
 * 返回算子分类的排序权重。
 * @param category 算子分类编码
 */
function rank(category: string): number {
  const at = CATEGORY_ORDER.indexOf(category as ModelingCategory)
  return at < 0 ? CATEGORY_ORDER.length : at
}

/**
 * 请求将指定算子添加到画布。
 * @param operator 目标算子定义
 */
function onAddOperator(operator: ModelingOperator): void {
  if (!props.isReadonly) emit('addOperator', operator.code)
}

/**
 * 处理算子拖向画布的起始事件；只读模式下阻止拖拽。
 * @param event 拖拽事件
 * @param operator 被拖拽的算子定义
 */
function onDragStart(event: DragEvent, operator: ModelingOperator): void {
  if (props.isReadonly || event.dataTransfer === null)
    return event.preventDefault()
  event.dataTransfer.setData(OPERATOR_MIME, operator.code)
  if (cardSizeOf(operator) === WIDE_CARD_SIZE)
    event.dataTransfer.setData(WIDE_OPERATOR_MIME, '1')
  event.dataTransfer.effectAllowed = 'copy'
}
</script>

<template>
  <aside class="dt-ml-palette">
    <DtSegmented
      v-model="mode"
      :options="paletteModes"
      aria-label="节点类型"
      class="dt-ml-palette__mode"
      block
    />
    <DtInput
      v-if="mode === 'observations'"
      v-model="chartKeyword"
      type="search"
      size="sm"
      placeholder="搜可视化"
      aria-label="搜可视化"
    />
    <DtInput
      v-else
      v-model="keyword"
      type="search"
      size="sm"
      placeholder="搜算子"
      aria-label="搜算子"
    />
    <DtSelect
      v-if="mode === 'operators'"
      v-model="category"
      :options="categoryOptions"
      aria-label="算子分类"
      size="sm"
    />
    <div class="dt-ml-palette__body">
      <template v-if="mode === 'observations'">
        <DtEmpty
          v-if="!chartKinds.length"
          inline
          title="没有匹配的可视化"
          hint="请调整关键词或清空搜索条件。"
        />
        <DtButton
          v-for="kind in chartKinds"
          :key="kind"
          icon="chart-line"
          size="sm"
          variant="ghost"
          intent="neutral"
          class="dt-ml-palette__item"
          :data-palette-observer="kind"
          :draggable="!isReadonly"
          :disabled="isReadonly"
          :title="OBSERVER_REQUIREMENTS[kind]"
          @dragstart="onObserverDrag($event, kind)"
          @click="emit('pickObserver', kind)"
        >
          {{ OBSERVER_LABELS[kind] }}
        </DtButton>
      </template>
      <template v-else>
        <DtEmpty
          v-if="groups.length === 0"
          inline
          title="没有匹配的算子"
          hint="请调整关键词或清空搜索条件。"
        />
        <section v-for="group in groups" :key="group.category">
          <h3 class="dt-ml-palette__title">
            {{ group.label }} <DtTag>{{ group.items.length }}</DtTag>
          </h3>
          <DtButton
            v-for="item in group.items"
            :key="item.code"
            variant="ghost"
            intent="neutral"
            size="sm"
            class="dt-ml-palette__item dt-ml-palette__operator"
            :draggable="!props.isReadonly"
            :disabled="props.isReadonly"
            :title="item.description"
            @dragstart="onDragStart($event, item)"
            @dblclick="onAddOperator(item)"
            @keydown.enter.prevent="onAddOperator(item)"
          >
            <DtIcon :name="item.icon" :size="14" />
            <span class="dt-ml-palette__name">{{ item.name }}</span>
            <DtTag
              v-if="(algorithmCounts.get(item.code) ?? 0) > 0"
              size="sm"
              :title="`${algorithmCounts.get(item.code)} 种算法，在配置中选择`"
              >{{ algorithmCounts.get(item.code) }}</DtTag
            >
          </DtButton>
        </section>
      </template>
    </div>
    <p v-if="!isReadonly" class="dt-ml-palette__hint">
      {{
        mode === 'observations'
          ? '点击或拖到画布，再选择数据来源'
          : '拖动或双击算子添加到画布'
      }}
    </p>
  </aside>
</template>

<style scoped lang="scss">
.dt-ml-palette {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  width: 13rem;
  padding: 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-panel);

  min-width: 0;
  box-sizing: border-box;
  &__mode {
    display: grid;
    flex-shrink: 0;
    grid-template-columns: minmax(max-content, 1fr) minmax(max-content, 1.4fr);
  }
  &__body {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.75rem;
    min-height: 0;
    overflow-y: auto;
  }

  &__title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 0 0 0.25rem;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__item {
    width: 100%;
    justify-content: flex-start;
  }
  &__item :deep(.dt-btn__label) {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  &__operator[draggable='true'] {
    cursor: grab;
    &:active {
      cursor: grabbing;
    }
  }

  &__name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__hint {
    margin: 0;
    color: var(--text-disabled);
    font-size: var(--ctl-hint-fs-sm);
    line-height: 1.4;
  }
}
</style>
