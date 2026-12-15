<script setup lang="ts">
/**
 * @fileoverview 结果面的六区骨架：整屏级截断 → 节点级块 → 逐路的块、完整数据与出处。
 *
 * ⚠ 一个节点可以有**多路输出**：切分给训练集与测试集、回归给模型与打分。摘要
 * 因此按端口建键；多路时用页签一次只摆一路，两路各摆一遍等于把同一份账印两遍。
 * ⚠ 没有讲解的运行（老运行）退回升级前的样子：不摆空区、不折叠、不多说一个字。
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
  /** 端口名 → 算子声明的中文标签。取不到就退回端口名本身。 */
  labels?: Record<string, string> | undefined
  /** 这次运行的 id 与节点 id，用于拼下载地址；显式含 undefined 以适配 exactOptionalPropertyTypes。 */
  runId?: string | undefined
  nodeId?: string | undefined
  /** 留下了全量结果的那些端口（摘要有 200 行硬上限，全量数据走下载链接）。 */
  exportedPorts?: readonly string[] | undefined
  /** 这一步讲的那些块；null = 这次运行没记。 */
  report?: Record<string, unknown> | null | undefined
  /** 结果摘要撑爆了字节预算，有一部分没存下来。 */
  isPreviewTruncated?: boolean | undefined
  /** 这一步是哪个算子；④ 区的公式骨架按它建键。空串 = 不摆公式。 */
  code?: string | undefined
  /** 这一步运行时冻结的参数快照，避免历史回看被当前画布修改污染。 */
  config?: Readonly<Record<string, unknown>> | undefined
}>()

const TABLE_ZONES: readonly ReportZone[] = [TABLE_ZONE]

const ports = computed(() => portPreviewsOf(props.payload))

/** 只有一路输出时不摆小标题——那时标题只是重复卡片名。 */
const isLabelled = computed(() => ports.value.length > 1)

const report = computed(() => reportOf(props.report))
const positiveLabel = computed(() =>
  numberAt(props.config ?? {}, 'positive_label'),
)

/** 有块才铺六区；一块都没有的运行照升级前的样子渲染（规格 §4.7）。 */
const hasFace = computed(() => report.value.blocks.length > 0)

const activePort = ref('')
const opened = ref(new Set<string>())
const closed = ref(new Set<string>())
watch([() => props.nodeId, () => props.code], () => {
  activePort.value = ''
  opened.value = new Set()
  closed.value = new Set()
})

function labelOf(port: string): string {
  return props.labels?.[port] ?? port
}

const portOptions = computed<DtSegmentedOption[]>(() =>
  ports.value.map((item) => ({ value: item.port, label: labelOf(item.port) })),
)

/** 页签选中的那一路；选中的端口不在了就退回第一路。 */
const shownPort = computed(() => {
  const all = ports.value
  const picked = all.find((item) => item.port === activePort.value)
  return picked?.port ?? all[0]?.port ?? ''
})

/** 多路输出时一次只渲染一路：两路各摆一遍等于把同一份账印两遍（规格 §3.4）。 */
const shownPorts = computed<PortPreview[]>(() => {
  const all = ports.value
  if (!hasFace.value || all.length < 2) return all
  return all.filter((item) => item.port === shownPort.value)
})

const nodeBlocks = computed(() => blocksOfPort(report.value.blocks, ''))

/**
 * ④ 区的公式：骨架随算子代码走，实参从这一步的块、逐路摘要与 config 快照取。
 *
 * ⚠ 跟着 `hasFace` 一起出现：没有讲解的老运行要一个字不多地退回升级前的样子
 * （规格 §4.7）。
 */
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

/** 挂在有块的那一段块流上，避免空节点级流把公式提到顶部或渲染两份。 */
const nodeFormulas = computed(() =>
  nodeBlocks.value.length > 0 ? formulas.value : [],
)

const portFormulas = computed(() =>
  nodeBlocks.value.length > 0 ? [] : formulas.value,
)

/** 有讲解时套卡片，没有讲解的老运行维持原样。 */
const shell = computed(() => (hasFace.value ? DtCard : 'section'))

const shellProps = computed(() =>
  hasFace.value ? { padding: 'sm' as const } : {},
)

function portBlocks(port: string) {
  return blocksOfPort(report.value.blocks, port)
}

/** 这一路的取数出处。只有帧才有出处，模型与评估都没有。 */
function provenanceOf(item: PortPreview) {
  return item.preview.kind === 'frame' ? item.preview.provenance : null
}

/** 取数触顶：数据根本没进来，与「摘要削了」是两回事（规格 §2-P5）。 */
const isSourceTruncated = computed(() =>
  ports.value.some((item) => provenanceOf(item)?.isTruncated === true),
)

/**
 * 摘要本身被削过。
 *
 * ⚠ 与「讲解被降档丢了几块」分开：那一档带得出标题，摆在块流里的原位说
 * （规格 §2-P5），这一档只知道明细行少了，只能在顶上说。
 */
const isPreviewTrimmed = computed(() => props.isPreviewTruncated === true)

/** 各路出处一字不差时只印一次——切分不改出处，印两遍是同一句话说两遍。 */
const isSharedProvenance = computed(() => {
  const marks = ports.value.map((item) => JSON.stringify(provenanceOf(item)))
  const first = marks[0]
  return (
    marks.length > 1 && first !== undefined && marks.every((m) => m === first)
  )
})

/**
 * 实际取到的区间，来自这一路（或节点级）的时间轴块。
 *
 * ⚠ 与请求区间分开：触顶时实际起点比请求起点晚得多（规格 §1.3 D-7）。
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

/** 这一路有没有全量结果可下；没有就不摆那个链接。 */
function downloadOf(port: string): ModelingFrameTarget | null {
  const runId = props.runId
  const nodeId = props.nodeId
  if (runId === undefined || nodeId === undefined) return null
  if (!(props.exportedPorts ?? []).includes(port)) return null
  return { runId, nodeId, port }
}

/** 「完整数据（12,480 行 × 8 列）」：点开之前也要知道点开有多少东西。 */
function dataTitleOf(item: PortPreview): string {
  const preview = item.preview
  if (preview.kind !== 'frame') return ZONE_TITLES[TABLE_ZONE]
  const shape = `${grouped(preview.rowCount)} 行 × ${preview.colCount} 列`
  return `${ZONE_TITLES[TABLE_ZONE]}（${shape}）`
}

/** 多路输出里非帧页签若无专属块则默认展开，避免切换页签看到空白折起态。 */
function isDefaultOpen(item: PortPreview): boolean {
  return (
    isLabelled.value &&
    item.preview.kind !== 'frame' &&
    portBlocks(item.port).length === 0
  )
}

function isOpen(item: PortPreview): boolean {
  if (!hasFace.value) return true
  if (opened.value.has(item.port)) return true
  return isDefaultOpen(item) && !closed.value.has(item.port)
}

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

interface Anchor {
  key: string
  label: string
  target: string
}

/** 锚点条按 `ZONE_ORDER` 排，只检查当前可见节点级块与当前页签的端口块。 */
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

  // ⚠ DtTable 自己没有 max-height：200 行是全高渲染，不套一层内滚整个弹窗会被撑长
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
