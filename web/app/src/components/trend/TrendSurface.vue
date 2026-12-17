<script setup lang="ts">
/**
 * @fileoverview 趋势图的公共面：顶上一条时间范围工具条，左边一栏勾选清单，
 * 右边一张占满剩余高度的折线图。点位历史与数据台账两个来源共用它，各自只管
 * 取数，各自的筛选控件从 `filters` 插槽塞进左栏。
 *
 * ⚠ 勾选清单**必须自己滚**，不能跟着页面一路铺下去：现场一个数据源几十上百个
 * 点位，平铺开就是一堵墙，把下面那张图挤成一条缝——而图才是这一页的正事。
 * ⚠ 曲线只在点「查询」之后变，不跟着勾选实时变。不说破的话，新勾的那一列
 * 要么画成一条空曲线（看着像「这列没数据」）、要么干脆不出现（看着像「没生效」），
 * 两种都会把人引去查采集，而实际上只是还没重查。
 * ⚠ 截断必须说清砍掉的是哪一头：曲线**开头**凭空少一截最容易被读成
 * 「那阵子采集坏了」（docs/DATASET_DESIGN.md §6.2）。
 * ⚠ 取数失败时**不画图**：一张空图与「这段时间确实没有数据」长得一模一样。
 * ⚠ 范围不合法的那句话摆在工具条**下面**，不走 `DtSelect` 的 `error`：
 * `DtField` 把错误渲染在控件底下，而这一行是 `items-end` 对齐的——一格长高
 * 就把它自己的控件顶上去，整条工具条当场错位。同理，这一行里任何控件都不许
 * 带 `error` / `hint`。
 */
import { computed, ref } from 'vue'

import {
  DtButton,
  DtCheckbox,
  DtDateTimeInput,
  DtEmpty,
  DtIcon,
  DtIconButton,
  DtLineChart,
  DtNotice,
  DtSelect,
} from '@dt/ui'
import type { DtSelectOption } from '@dt/contracts'
import type { DtChartSeries } from '@dt/ui'

import PageWarning from '@/components/layout/PageWarning.vue'
import { MAX_TREND_SERIES, type TrendItem } from '@/features/trend/trendSeries'
import {
  TREND_RANGE_CUSTOM,
  TREND_RANGE_PRESETS,
  resolveTrendRange,
  type TrendRangeValue,
} from '@/features/trend/trendRange'

const props = defineProps<{
  /** 可勾的项；空数组即这一面眼下没有画得出的东西。 */
  items: readonly TrendItem[]
  selected: readonly string[]
  series: readonly DtChartSeries[]
  loading: boolean
  /** 勾选或查询条件已经与上一次查询对不上。 */
  dirty: boolean
  /** 截断的那一句，没截断给 null。 */
  truncation: string | null
  /** 取数失败的那一句，有它就不画图。 */
  failure: string | null
  range: TrendRangeValue
  /** 一条可勾的都没有时的引导语。 */
  blankHint: string
  caption: { completedAt: string; footnote: string }
}>()

const emit = defineEmits<{
  toggle: [key: string]
  clear: []
  query: []
  'update:range': [range: TrendRangeValue]
}>()

const rangeOptions: readonly DtSelectOption[] = TREND_RANGE_PRESETS.map(
  (preset) => ({ value: preset.value, label: preset.label }),
)

const raw = ref(false)
const plotted = computed(
  () =>
    props.series.filter((item) =>
      item.points.some(([, value]) => value !== null),
    ).length,
)
const chartSeries = computed(() =>
  props.series.map((item) => ({
    ...item,
    decimals: raw.value ? undefined : (item.decimals ?? 2),
  })),
)
const isCustom = computed(() => props.range.preset === TREND_RANGE_CUSTOM)
const isFull = computed(() => props.selected.length >= MAX_TREND_SERIES)
// ⚠ 传 0 当「现在」：预设档不看时钟就定得下合不合法，自定义档也只比两端的先后
const rangeProblem = computed(() => resolveTrendRange(props.range, 0).problem)
const canQuery = computed(
  () => props.selected.length > 0 && rangeProblem.value === null,
)
const selectedItems = computed(() => {
  const byKey = new Map(props.items.map((one) => [one.key, one] as const))
  return props.selected.map((key) => ({
    key,
    label: byKey.get(key)?.label ?? key,
  }))
})

function patchRange(patch: Partial<TrendRangeValue>): void {
  emit('update:range', { ...props.range, ...patch })
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3">
    <div
      class="flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-surface-panel/70 px-3 py-2.5"
    >
      <div class="flex flex-wrap items-end gap-3">
        <div class="w-40">
          <DtSelect
            :model-value="range.preset"
            :options="rangeOptions"
            label="时间范围"
            size="sm"
            @update:model-value="patchRange({ preset: $event })"
          />
        </div>
        <DtDateTimeInput
          v-if="isCustom"
          :model-value="range.from"
          label="开始"
          size="sm"
          @update:model-value="patchRange({ from: $event })"
        />
        <DtDateTimeInput
          v-if="isCustom"
          :model-value="range.to"
          label="结束"
          size="sm"
          @update:model-value="patchRange({ to: $event })"
        />
        <slot name="options" />
        <DtButton
          size="sm"
          :loading="loading"
          :disabled="!canQuery"
          variant="solid"
          intent="primary"
          icon="chart-line"
          aria-label="查询"
          @click="emit('query')"
        >
          查询 {{ selected.length }} 条
        </DtButton>
        <span
          v-if="caption.completedAt && selected.length && !loading && !failure"
          class="self-center text-xs text-text-secondary"
        >
          查询于 {{ caption.completedAt }}
        </span>
      </div>

      <p v-if="rangeProblem" class="text-xs text-state-danger" role="alert">
        {{ rangeProblem }}
      </p>
    </div>

    <div class="flex min-h-0 flex-1 flex-col gap-3 xl:flex-row">
      <aside
        class="flex min-h-0 shrink-0 flex-col gap-2.5 rounded-lg border border-border-subtle bg-surface-panel/70 p-3 xl:w-80"
      >
        <slot name="filters" />

        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-text-secondary">
            已选 {{ selected.length }} / {{ MAX_TREND_SERIES }} 条 · 已绘制
            {{ plotted }}
          </span>
          <DtIconButton
            variant="ghost"
            intent="neutral"
            size="sm"
            :disabled="selected.length === 0"
            icon="close"
            label="清空"
            @click="emit('clear')"
          />
        </div>

        <div
          v-if="selectedItems.length > 0"
          class="flex flex-wrap gap-1"
          data-test="trend-selected-chips"
        >
          <button
            v-for="chosen in selectedItems"
            :key="chosen.key"
            type="button"
            class="inline-flex max-w-full items-center gap-1 rounded-full border border-accent-primary/35 bg-accent-primary/10 px-2 py-0.5 text-2xs text-accent-on-surface transition-colors hover:bg-accent-primary/20"
            :title="`取消选择 ${chosen.label}`"
            @click="emit('toggle', chosen.key)"
          >
            <span class="truncate">{{ chosen.label }}</span>
            <DtIcon name="close" :size="11" class="shrink-0" />
          </button>
        </div>

        <fieldset
          class="min-h-0 max-h-48 flex-1 overflow-y-auto rounded-md border border-border-subtle bg-surface-sunken/40 p-2 xl:max-h-none"
        >
          <legend class="sr-only">趋势指标选择</legend>
          <!-- 竖排档：这一栏只有 20rem 宽，行式空态会把标题挤成两行 -->
          <DtEmpty
            v-if="items.length === 0"
            icon="chart-line"
            title="暂无可选指标"
            :hint="blankHint"
          />
          <DtCheckbox
            v-for="item in items"
            v-else
            :key="item.key"
            class="w-full py-1"
            :model-value="selected.includes(item.key)"
            :label="item.label"
            :disabled="isFull && !selected.includes(item.key)"
            @update:model-value="emit('toggle', item.key)"
          />
        </fieldset>

        <p class="text-xs text-text-disabled">
          {{
            isFull
              ? `最多选择 ${MAX_TREND_SERIES} 条曲线。请先取消已选项再添加。`
              : `最多显示 ${MAX_TREND_SERIES} 条曲线。断点表示该时段缺少数据。`
          }}
        </p>
      </aside>

      <section
        class="flex min-h-0 flex-1 flex-col gap-2 rounded-lg border border-border-subtle bg-surface-panel/70 p-3"
      >
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2"
        >
          <span class="text-xs font-medium text-text-secondary">趋势曲线</span>
          <DtButton
            size="xs"
            :variant="raw ? 'soft' : 'ghost'"
            :intent="raw ? 'primary' : 'neutral'"
            :aria-pressed="raw"
            data-test="trend-raw-toggle"
            @click="raw = !raw"
          >
            {{ raw ? '恢复显示精度' : '悬浮显示原值' }}
          </DtButton>
        </div>

        <PageWarning
          v-if="dirty"
          title="查询条件已更改"
          message="当前显示上次查询结果，请点击「查询」更新曲线。"
        />
        <PageWarning
          v-if="truncation"
          title="曲线数据已截断"
          :message="truncation"
        />

        <DtNotice v-if="failure" intent="danger" icon="alert-circle">
          {{ failure }}
        </DtNotice>
        <!-- 失败时图的位置也要有东西占着，否则右边整块空白像没渲染完 -->
        <DtEmpty
          v-if="failure"
          class="min-h-0 flex-1"
          icon="alert-circle"
          title="未查询到数据"
          hint="请调整筛选条件后重新查询。"
        />
        <DtEmpty
          v-else-if="selected.length === 0"
          class="min-h-0 flex-1"
          icon="chart-line"
          title="请选择趋势指标"
          hint="在左侧选择指标后，点击「查询」查看趋势曲线。"
        />
        <slot v-else-if="$slots.empty" name="empty" />
        <DtLineChart
          v-else
          class="min-h-0 flex-1"
          height="100%"
          :series="chartSeries"
          :loading="loading"
          aria-label="趋势曲线"
        />

        <p v-if="caption.footnote" class="text-xs text-text-disabled">
          {{ caption.footnote }}
        </p>
      </section>
    </div>
  </div>
</template>
