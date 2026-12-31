<script setup lang="ts">
/**
 * @fileoverview 步骤结果展示视图，按分区组织截断提示、节点说明、输出端口详情、数据预览与来源信息。
 */
import { DtCard, DtEmpty, DtIcon, DtSegmented } from '@dt/ui'
import type { DtSegmentedOption, ModelingOperator } from '@dt/contracts'
import { computed, ref, watch } from 'vue'

import type { ModelingFrameTarget } from '@/api/modeling'

import { formulasOf } from '../scripts/formulaCatalog'
import { numberAt } from '../scripts/formulaArgs'
import { grouped } from '../scripts/numbers'
import type { PortPreview } from '../scripts/preview'
import { portPreviewsOf } from '../scripts/preview'
import { axisOf, recordOf, reportOf } from '../scripts/reportBlocks'
import type { ReportZone } from '../scripts/zones'
import {
  FORMULA_ZONE,
  LEAD_ZONES,
  TABLE_ZONE,
  ZONE_ORDER,
  ZONE_TITLES,
  blocksOfPort,
} from '../scripts/zones'

import FrameView from './FrameView.vue'
import FrameDownloadButton from './FrameDownloadButton.vue'
import MetricsView from './MetricsView.vue'
import ModelView from './ModelView.vue'
import ProvenanceBar from './ProvenanceBar.vue'
import ReportBlocks from './ReportBlocks.vue'
import TruncationNotice from './TruncationNotice.vue'
import UnknownView from './UnknownView.vue'

const props = defineProps<{
  payload: Record<string, unknown>
  operator?: ModelingOperator | undefined
  /** 端口名到中文标签的映射，缺失时使用端口名本身。 */
  labels?: Record<string, string> | undefined
  /** 当前运行标识，用于构建全量结果下载目标。 */
  runId?: string | undefined
  nodeId?: string | undefined
  /** 支持导出全量结果的输出端口列表。 */
  exportedPorts?: readonly string[] | undefined
  /** 当前步骤的说明报告内容。 */
  report?: Record<string, unknown> | null | undefined
  /** 预览摘要是否因容量限制被截断。 */
  isPreviewTruncated?: boolean | undefined
  /** 当前步骤对应的算子编码。 */
  code?: string | undefined
  /** 当前步骤运行时的冻结参数快照。 */
  config?: Readonly<Record<string, unknown>> | undefined
}>()

const TABLE_ZONES: readonly ReportZone[] = [TABLE_ZONE] // 表格分区列表

const ports = computed(() => portPreviewsOf(props.payload))

/** 是否展示输出端口标题。 */
const isLabelled = computed(() => ports.value.length > 1)

const report = computed(() => reportOf(props.report))
const positiveLabel = computed(() =>
  numberAt(props.config ?? {}, 'positive_label'),
)

/** 是否存在可展示的分区说明内容。 */
const hasFace = computed(() => report.value.blocks.length > 0)

const activePort = ref('')
const opened = ref(new Set<string>())
const closed = ref(new Set<string>())
watch([() => props.nodeId, () => props.code], () => {
  activePort.value = ''
  opened.value = new Set()
  closed.value = new Set()
})

/**
 * 获取输出端口的展示标签。
 * @param port 输出端口名称
 */
function labelOf(port: string): string {
  return props.labels?.[port] ?? port
}

const portOptions = computed<DtSegmentedOption[]>(() =>
  ports.value.map((item) => ({ value: item.port, label: labelOf(item.port) })),
)

/** 当前选中的输出端口名称。 */
const shownPort = computed(() => {
  const all = ports.value
  const picked = all.find((item) => item.port === activePort.value)
  return picked?.port ?? all[0]?.port ?? ''
})

/** 当前实际展示的输出端口列表。 */
const shownPorts = computed<PortPreview[]>(() => {
  const all = ports.value
  if (!hasFace.value || all.length < 2) return all
  return all.filter((item) => item.port === shownPort.value)
})

const nodeBlocks = computed(() => blocksOfPort(report.value.blocks, ''))

/** 当前步骤用于展示的公式说明列表。 */
const formulas = computed(() =>
  hasFace.value && props.code !== undefined && props.code !== ''
    ? formulasOf(props.code, {
        blocks: report.value.blocks,
        ports: ports.value,
        config: props.config ?? {},
        schema: props.operator?.config_schema,
      })
    : [],
)

/** 节点级分区中展示的公式说明列表。 */
const nodeFormulas = computed(() =>
  nodeBlocks.value.length > 0 ? formulas.value : [],
)

/** 端口级分区中展示的公式说明列表。 */
const portFormulas = computed(() =>
  nodeBlocks.value.length > 0 ? [] : formulas.value,
)

/** 输出内容外层容器组件。 */
const shell = computed(() => (hasFace.value ? DtCard : 'section'))

const shellProps = computed(() =>
  hasFace.value ? { padding: 'sm' as const } : {},
)

/**
 * 获取指定输出端口对应的说明块列表。
 * @param port 输出端口名称
 */
function portBlocks(port: string) {
  return blocksOfPort(report.value.blocks, port)
}

/**
 * 获取指定输出端口的数据来源信息。
 * @param item 输出端口预览项
 */
function provenanceOf(item: PortPreview) {
  return item.preview.kind === 'frame' ? item.preview.provenance : null
}

/** 是否存在数据来源被截断的输出端口。 */
const isSourceTruncated = computed(() =>
  ports.value.some((item) => provenanceOf(item)?.isTruncated === true),
)

/** 结果预览摘要是否被截断。 */
const isPreviewTrimmed = computed(() => props.isPreviewTruncated === true)

/** 多路输出是否共用同一数据来源。 */
const isSharedProvenance = computed(() => {
  const marks = ports.value.map((item) => JSON.stringify(provenanceOf(item)))
  const first = marks[0]
  return (
    marks.length > 1 && first !== undefined && marks.every((m) => m === first)
  )
})

/**
 * 获取指定输出端口的实际数据时间范围。
 * @param port 输出端口名称
 */
function actualSpanOf(port: string) {
  const found = report.value.blocks.find(
    (block) =>
      block.kind === 'axis' && (block.port === port || block.port === ''),
  )
  if (found === undefined) return { since: null, until: null }
  const axis = axisOf(found.payload)
  return { since: axis.actualSince, until: axis.actualUntil }
}

/**
 * 获取指定输出端口的全量结果下载目标，不可下载时返回空值。
 * @param port 输出端口名称
 */
function downloadOf(port: string): ModelingFrameTarget | null {
  const runId = props.runId
  const nodeId = props.nodeId
  if (runId === undefined || nodeId === undefined) return null
  if (!(props.exportedPorts ?? []).includes(port)) return null
  return { runId, nodeId, port }
}

/**
 * 生成输出数据区域的标题文案。
 * @param item 输出端口预览项
 */
function dataTitleOf(item: PortPreview): string {
  const preview = item.preview
  if (preview.kind !== 'frame') return ZONE_TITLES[TABLE_ZONE]
  const shape = `${grouped(preview.rowCount)} 行 × ${preview.colCount} 列`
  return `${ZONE_TITLES[TABLE_ZONE]}（${shape}）`
}

/**
 * 判断输出端口在多路切换时是否默认展开数据区。
 * @param item 输出端口预览项
 */
function isDefaultOpen(item: PortPreview): boolean {
  return (
    isLabelled.value &&
    item.preview.kind !== 'frame' &&
    portBlocks(item.port).length === 0
  )
}

/**
 * 判断指定输出端口的数据区当前是否处于展开状态。
 * @param item 输出端口预览项
 */
function isOpen(item: PortPreview): boolean {
  if (!hasFace.value) return true
  if (opened.value.has(item.port)) return true
  return isDefaultOpen(item) && !closed.value.has(item.port)
}

/**
 * 切换指定输出端口的数据区展开状态。
 * @param item 输出端口预览项
 */
function toggle(item: PortPreview): void {
  const nextOpened = new Set(opened.value)
  const nextClosed = new Set(closed.value)
  if (isOpen(item)) {
    nextOpened.delete(item.port)
    nextClosed.add(item.port)
  } else {
    nextClosed.delete(item.port)
    nextOpened.add(item.port)
  }
  opened.value = nextOpened
  closed.value = nextClosed
}

/** 分区导航锚点项。 */
interface Anchor {
  key: string
  label: string
  target: string
}

/** 当前可见分区对应的导航锚点列表。 */
const anchors = computed<Anchor[]>(() => {
  const visible = [...nodeBlocks.value, ...portBlocks(shownPort.value)]
  const found: Anchor[] = []
  for (const zone of ZONE_ORDER) {
    if (zone === TABLE_ZONE) continue
    const hasOwn = zone === FORMULA_ZONE && formulas.value.length > 0
    if (hasOwn || visible.some((block) => block.zone === zone)) {
      found.push({
        key: zone,
        label: ZONE_TITLES[zone],
        target: `[data-zone="${zone}"]`,
      })
    }
  }
  found.push({
    key: 'data',
    label: ZONE_TITLES[TABLE_ZONE],
    target: '[data-anchor="data"]',
  })
  return found
})

const rootRef = ref<HTMLElement | null>(null)

/**
 * 滚动定位到指定的分区锚点。
 * @param target 目标元素的选择器
 */
function jump(target: string): void {
  const found = rootRef.value?.querySelector(target)
  if (found instanceof HTMLElement) {
    found.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
}
</script>

<template>
  <DtEmpty v-if="ports.length === 0" title="当前步骤暂无结果" />
  <div v-else ref="rootRef" class="dt-ml-result">
    <nav v-if="hasFace" class="dt-ml-result__anchors">
      <button
        v-for="anchor in anchors"
        :key="anchor.key"
        type="button"
        class="dt-ml-result__anchor"
        @click="jump(anchor.target)"
      >
        {{ anchor.label }}
      </button>
    </nav>
    <TruncationNotice v-if="hasFace && isSourceTruncated" kind="source" />
    <TruncationNotice v-if="isPreviewTrimmed" kind="budget" scope="preview" />
    <ReportBlocks
      v-if="hasFace"
      :blocks="nodeBlocks"
      :zones="LEAD_ZONES"
      :dropped="report.dropped"
      :note="report.note"
      :formulas="nodeFormulas"
    />
    <DtSegmented
      v-if="hasFace && isLabelled"
      :model-value="shownPort"
      :options="portOptions"
      variant="tabs"
      aria-label="步骤输出"
      @update:model-value="activePort = $event"
    />
    <component
      :is="shell"
      v-for="item in shownPorts"
      :key="item.port"
      v-bind="shellProps"
      class="dt-ml-result__unit"
    >
      <header
        v-if="!hasFace && (isLabelled || downloadOf(item.port))"
        class="dt-ml-result__head"
      >
        <h4 v-if="isLabelled" class="dt-ml-result__port">
          {{ labelOf(item.port) }}
        </h4>
        <FrameDownloadButton :target="downloadOf(item.port)" />
      </header>
      <ReportBlocks
        v-if="hasFace"
        :blocks="portBlocks(item.port)"
        :zones="LEAD_ZONES"
        :formulas="portFormulas"
      />
      <div class="dt-ml-result__data" data-anchor="data">
        <button
          v-if="hasFace"
          type="button"
          class="dt-ml-result__toggle"
          :aria-expanded="isOpen(item)"
          @click="toggle(item)"
        >
          <DtIcon
            class="dt-ml-result__chevron"
            :name="isOpen(item) ? 'chevron-down' : 'chevron-right'"
            :size="14"
          />
          {{ dataTitleOf(item) }}
        </button>
        <div v-if="isOpen(item)" :class="{ 'dt-ml-result__scroll': hasFace }">
          <ReportBlocks
            v-if="hasFace"
            :blocks="portBlocks(item.port)"
            :zones="TABLE_ZONES"
            is-untitled
          />
          <FrameView
            v-if="item.preview.kind === 'frame'"
            :preview="item.preview"
            :has-provenance-bar="hasFace"
            :has-full-export="downloadOf(item.port) !== null"
          />
          <ModelView
            v-else-if="item.preview.kind === 'model'"
            :preview="item.preview"
            :operator="props.operator"
            :config="props.config"
          />
          <MetricsView
            v-else-if="item.preview.kind === 'metrics'"
            :preview="item.preview"
            :code="props.code"
            :positive-label="positiveLabel"
            :classification-average="
              typeof props.config?.['average'] === 'string'
                ? props.config['average']
                : 'binary'
            "
            :has-blocks="portBlocks(item.port).length > 0"
          />
          <UnknownView
            v-else
            :note="item.preview.note"
            :raw="recordOf(props.payload[item.port])"
          />
        </div>
      </div>
      <ProvenanceBar
        v-if="hasFace"
        :table-codes="provenanceOf(item)?.tableCodes ?? []"
        :since="provenanceOf(item)?.since ?? null"
        :until="provenanceOf(item)?.until ?? null"
        :actual-since="actualSpanOf(item.port).since"
        :actual-until="actualSpanOf(item.port).until"
        :download-target="downloadOf(item.port)"
      />
      <p v-if="hasFace && isSharedProvenance" class="dt-ml-result__shared">
        各输出共用同一数据来源。
      </p>
    </component>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-result {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;

  &__unit {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  &__anchors {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    padding: 0.25rem 0 0.375rem;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--surface-base);
  }

  &__anchor {
    padding: 0.125rem 0.5rem;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
    cursor: pointer;

    &:hover {
      border-color: var(--border-hover);
      color: var(--text-primary);
    }
  }

  &__head {
    display: flex;
    gap: 0.75rem;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: 0.5rem;
  }

  &__port {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    font-weight: 600;
  }

  &__data {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  &__toggle {
    display: inline-flex;
    gap: 0.25rem;
    align-items: center;
    align-self: flex-start;
    padding: 0;
    border: none;
    background: none;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
    cursor: pointer;

    &:hover {
      color: var(--text-primary);
    }
  }

  &__scroll {
    max-height: 28rem;
    overflow: auto;
  }

  &__shared {
    margin: 0.25rem 0 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
