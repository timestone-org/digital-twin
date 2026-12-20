<script setup lang="ts">
/** @fileoverview 报告试算结果：展示指标、采集/API 取数明细与正文节点预览，缺失与截断显式可见。 */
import { computed } from 'vue'
import { DtCard, DtNotice } from '@dt/ui'
import type { ReportPreview } from '@dt/contracts'
import { formatDateTime } from '@/utils/datetime'
import ReportChart from '@/features/reports/components/ReportChart.vue'
import ReportTable from './ReportTable.vue'
import { hasChartData } from '@/features/reports/scripts/reportChartTheme'

const props = defineProps<{ preview: ReportPreview }>()

const collectViews = computed(() =>
  (props.preview.collect_results ?? []).map((result) => ({
    ...result,
    rows: result.rows ?? [],
    node: {
      kind: 'dsTable',
      columns: result.columns ?? [],
      rows: result.rows ?? [],
    },
  })),
)

const apiViews = computed(() =>
  (props.preview.api_results ?? []).map((result) => ({
    ...result,
    rows: result.rows ?? [],
    node: {
      kind: 'dsTable',
      columns: result.columns ?? [],
      rows: result.rows ?? [],
    },
  })),
)

const METRIC_DECIMALS = 2 // 数值指标默认小数位

/** 格式化试算指标值为展示文本。 @param metric 试算指标结果 */
function metricText(metric: ReportPreview['metrics'][number]): string {
  if (metric.value === null) return '—'
  if (typeof metric.value === 'string' && metric.value.trim() === '') return '—'
  if (metric.value_kind !== 'number' || typeof metric.value !== 'string')
    return String(metric.value)
  const value = Number(metric.value)
  return Number.isFinite(value) ? value.toFixed(METRIC_DECIMALS) : metric.value
}

const DATA_NODE_KINDS = new Set(['line', 'bar', 'pie', 'dsChart', 'dsTable']) // 数据型正文节点类型集合
const nodeViews = computed(() =>
  Object.entries(props.preview.nodes).map(([path, node]) => {
    const hasChart = hasChartData(node)
    const hasTableData = (node.rows?.length ?? 0) > 0
    return {
      path,
      node,
      hasChartData: hasChart,
      hasTableData,
      isEmpty:
        DATA_NODE_KINDS.has(node.kind) &&
        !hasChart &&
        !hasTableData &&
        !node.text,
    }
  }),
)
</script>

<template>
  <DtCard title="试算结果" icon="activity" padding="sm">
    <div class="flex flex-col gap-3">
      <p class="text-sm">
        报告期 {{ preview.period }} · {{ preview.timezone }}
      </p>
      <p v-if="preview.checked_at" class="text-xs text-text-secondary">
        核对时间
        {{ formatDateTime(preview.checked_at) }}；生成 Word
        时将重新获取最新数据。
      </p>
      <DtNotice :intent="preview.is_valid ? 'success' : 'danger'">
        {{
          preview.is_valid
            ? '数据核对已通过'
            : '数据核对未通过，请检查来源配置与下方错误后重新试算'
        }}
      </DtNotice>
      <DtNotice
        v-for="warning in preview.warnings"
        :key="warning"
        intent="warning"
      >
        {{ warning }}
      </DtNotice>
      <div v-for="metric in preview.metrics" :key="metric.name" class="text-sm">
        <strong>{{ metric.name }}</strong
        >：<span
          :title="
            metric.value === null ||
            (typeof metric.value === 'string' && metric.value.trim() === '')
              ? undefined
              : String(metric.value)
          "
          >{{ metricText(metric) }}</span
        >
        <span v-if="metric.is_truncated"> （数据已截断） </span>
        <DtNotice v-if="metric.error" intent="danger">
          {{ metric.error }}。请检查该指标的数据来源与字段映射。
        </DtNotice>
        <p v-if="metric.is_stale" class="text-xs text-text-secondary">
          使用了报告期之前的数据或采集源当前离线，请核对取数时间。
        </p>
      </div>

      <DtCard
        v-for="source in collectViews"
        :key="`collect-${source.source_code}`"
        :title="`采集 · ${source.name}`"
        padding="sm"
      >
        <DtNotice v-if="source.error" intent="danger">
          {{ source.error }}
        </DtNotice>
        <p v-else class="mb-2 text-xs text-text-secondary">
          本次获取 {{ source.row_count }} 行，以下展示前
          {{ source.rows.length }} 行采集数据。
        </p>
        <ReportTable v-if="source.rows.length" :node="source.node" />
        <DtNotice v-else-if="!source.error" intent="info">
          本期暂无采集数据，请确认点位在线状态或是否已开启归档。
        </DtNotice>
      </DtCard>

      <DtCard
        v-for="source in apiViews"
        :key="`api-${source.source_code}`"
        :title="`API · ${source.name}`"
        padding="sm"
      >
        <DtNotice v-if="source.error" intent="danger">
          {{ source.error }}
        </DtNotice>
        <p v-else class="mb-2 text-xs text-text-secondary">
          本次获取 {{ source.row_count }} 行，以下展示前
          {{ source.rows.length }} 行映射结果。
        </p>
        <ReportTable v-if="source.rows.length" :node="source.node" />
        <DtNotice v-else-if="!source.error" intent="info">
          API 已返回，本期暂无匹配数据。请核对参数、数据位置与时间窗口模式。
        </DtNotice>
      </DtCard>

      <DtCard
        v-for="view in nodeViews"
        :key="view.path"
        :title="view.node.title || view.node.text || '数据节点'"
        padding="sm"
      >
        <DtNotice v-if="view.node.is_stale" intent="warning">
          使用了陈旧数据或报告期之前的数据
        </DtNotice>
        <DtNotice v-if="view.node.is_truncated" intent="warning">
          数据已截断，请缩小范围或调整行数上限
        </DtNotice>
        <div v-if="view.hasChartData" class="max-w-xl">
          <ReportChart :node="view.node" />
        </div>
        <ReportTable v-if="view.hasTableData" :node="view.node" />
        <DtNotice v-if="view.isEmpty" intent="info">
          当前报告期暂无可展示数据
        </DtNotice>
      </DtCard>
    </div>
  </DtCard>
</template>
