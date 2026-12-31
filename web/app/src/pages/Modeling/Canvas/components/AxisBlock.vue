<script setup lang="ts">
/**
 * @fileoverview 展示时间轴类报告块，包括数据覆盖与断档、请求与实际时段对比、
 * 切分先后顺序、交叉验证折分布及窗口示意，并附带时区与上限提示说明。
 */
import { formatLocalMinute } from '@dt/ui'
import { computed } from 'vue'

import type {
  TimelineRow,
  TimelineScale,
  TimelineSegment,
  TimelineTone,
} from '../scripts/timelineGeometry'
import { grouped, niceNumber, percentText } from '../scripts/numbers'
import type { ReportBlock } from '../scripts/reportBlocks'
import { axisOf } from '../scripts/reportBlocks'

import BlockNotes from './BlockNotes.vue'
import TimelineBand from './TimelineBand.vue'

const props = defineProps<{ block: ReportBlock }>()

const MAX_GAPS = 20 // 断档显示上限
const MAX_SEGMENTS = 20 // 区段显示上限

// 时间段视觉语义白名单
const TONES: readonly TimelineTone[] = [
  'primary',
  'secondary',
  'requested',
  'shuffled',
]

/**
 * 规范化区段语义档位，未知值回退为主段样式。
 * @param text 待识别的档位文本
 */
function toneOf(text: string): TimelineTone {
  return TONES.find((one) => one === text) ?? 'primary'
}

/**
 * 提取有限数值，非数值或无限值视为缺失。
 * @param value 待校验的原始值
 */
function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 提取字符串值，非字符串视为空文本。
 * @param value 待校验的原始值
 */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 将时间文本解析为毫秒时间戳，无法解析时视为缺失。
 * @param text 待解析的时间文本
 */
function momentOf(text: string | null): number | null {
  if (text === null) return null
  const at = Date.parse(text)
  return Number.isFinite(at) ? at : null
}

/** 规范化后的区段或折记录结构。 */
interface SegmentRead {
  since: number | null
  until: number | null
  label: string
  tone: TimelineTone
  name: string
  testSince: number | null
  testUntil: number | null
}

/**
 * 读取并规范化原始区段列表。
 * @param items 原始区段记录列表
 */
function readSegments(
  items: readonly Record<string, unknown>[],
): SegmentRead[] {
  return items.map((item) => ({
    since: numberOf(item['since']),
    until: numberOf(item['until']),
    label: textOf(item['label']),
    tone: toneOf(textOf(item['tone'])),
    name: textOf(item['name']),
    testSince: numberOf(item['test_since']),
    testUntil: numberOf(item['test_until']),
  }))
}

const axis = computed(() => axisOf(props.block.payload))

const segments = computed(() => readSegments(axis.value.segments))

const gaps = computed(() => readSegments(axis.value.gaps))

const missing = computed(() =>
  axis.value.gaps.reduce(
    (sum, item) => sum + (numberOf(item['missing']) ?? 0),
    0,
  ),
)

/** 交叉验证折的训练与测试范围结构。 */
interface FoldRow {
  name: string
  since: number
  until: number
  testSince: number
  testUntil: number
}

const folds = computed<FoldRow[]>(() => {
  const made: FoldRow[] = []
  for (const one of segments.value) {
    const { since, until, testSince, testUntil } = one
    if (since === null || until === null) continue
    if (testSince === null || testUntil === null) continue
    made.push({
      name: one.name === '' ? one.label : one.name,
      since,
      until,
      testSince,
      testUntil,
    })
  }
  return made
})

const scale = computed<TimelineScale>(() =>
  textOf(props.block.payload['scale']) === 'index' || folds.value.length > 0
    ? 'index'
    : 'time',
)

const sinceMs = computed(() => momentOf(axis.value.actualSince))
const untilMs = computed(() => momentOf(axis.value.actualUntil))

const coverRow = computed<TimelineRow | null>(() => {
  const since = sinceMs.value
  const until = untilMs.value
  if (scale.value !== 'time' || since === null || until === null) return null
  if (axis.value.occupancy.length === 0 && gaps.value.length === 0) return null
  const holes = gaps.value
    .filter((one) => one.since !== null && one.until !== null)
    .map((one) => ({ since: one.since ?? 0, until: one.until ?? 0 }))
    .sort((left, right) => left.since - right.since)
  const made: TimelineSegment[] = []
  let cursor = since
  for (const hole of holes) {
    const to = Math.min(hole.until, until)
    if (to <= cursor) continue
    const from = Math.max(hole.since, cursor)
    if (from > cursor) {
      made.push({
        since: cursor,
        until: from,
        label: '有数据',
        tone: 'primary',
      })
    }
    cursor = to
  }
  if (cursor < until) {
    made.push({ since: cursor, until, label: '有数据', tone: 'primary' })
  }
  return {
    name: '实际覆盖',
    segments: made,
    showGaps: true,
    coverageBounds: { low: since, high: until },
  }
})

const requested = computed(() =>
  segments.value.filter(
    (one) =>
      one.tone === 'requested' && one.since !== null && one.until !== null,
  ),
)

const span = computed<{ low: number; high: number } | null>(() => {
  const found = requested.value
  if (found.length === 0 || scale.value !== 'time') return null
  const lows = found.map((one) => one.since ?? 0)
  const highs = found.map((one) => one.until ?? 0)
  return { low: Math.min(...lows), high: Math.max(...highs) }
})

const boundaryFacts = computed<string[]>(() => {
  const asked = span.value
  const since = sinceMs.value
  const until = untilMs.value
  if (asked === null || since === null || until === null) return []
  return asked.low < since || asked.high > until
    ? ['请求区间超出实际样本时段的部分未覆盖，不计为样本间断档。']
    : []
})

/**
 * 将已读取的区段记录转换为可绘制的时间轴区段列表。
 * @param found 待转换的区段记录列表
 */
function laid(found: readonly SegmentRead[]): TimelineSegment[] {
  const made: TimelineSegment[] = []
  for (const one of found) {
    if (one.since === null || one.until === null) continue
    made.push({
      since: one.since,
      until: one.until,
      label: one.label === '' ? '一段' : one.label,
      tone: one.tone,
    })
  }
  return made
}

const rows = computed<TimelineRow[]>(() => {
  if (folds.value.length > 0) {
    return folds.value.map((fold) => ({
      name: fold.name === '' ? '一折' : fold.name,
      segments: [
        {
          since: fold.since,
          until: fold.until,
          label: '训练段',
          tone: 'primary',
        },
        {
          since: fold.testSince,
          until: fold.testUntil,
          label: '测试段',
          tone: 'secondary',
        },
      ],
    }))
  }
  const made: TimelineRow[] = []
  const cover = coverRow.value
  if (cover !== null && cover.segments.length > 0) made.push(cover)
  const asked = laid(requested.value)
  if (asked.length > 0) made.push({ name: '请求区间', segments: asked })
  const rest = laid(segments.value.filter((one) => one.tone !== 'requested'))
  if (rest.length > 0) {
    made.push({
      name: scale.value === 'index' ? '窗口' : '区段',
      segments: rest,
    })
  }
  return made
})

// 耗时换算显示单位列表
const UNITS: readonly { ms: number; name: string }[] = [
  { ms: 86_400_000, name: '天' },
  { ms: 3_600_000, name: '小时' },
  { ms: 60_000, name: '分钟' },
  { ms: 1000, name: '秒' },
]

/**
 * 将毫秒时长格式化为易读的时间跨度文本。
 * @param ms 时长毫秒数
 */
function spanText(ms: number): string {
  const size = Math.abs(ms)
  const unit = UNITS.find((one) => size >= one.ms)
  if (unit === undefined) return `${grouped(Math.round(size))} 毫秒`
  return `${niceNumber(Math.round((size / unit.ms) * 100) / 100)} ${unit.name}`
}

/**
 * 将业务时区偏移分钟数格式化为 UTC 偏移文本。
 * @param minutes 时区偏移分钟数
 */
function tzText(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+'
  const size = Math.abs(minutes)
  const hours = String(Math.floor(size / 60)).padStart(2, '0')
  return `UTC${sign}${hours}:${String(size % 60).padStart(2, '0')}`
}

/**
 * 生成交叉验证折的时间顺序说明文本。
 * @param found 交叉验证折列表
 */
function foldNote(found: readonly FoldRow[]): string {
  const forward = found.every((fold) => fold.testSince >= fold.until)
  return forward
    ? `共 ${grouped(found.length)} 折，均使用测试段之前的记录训练（前向链验证）。`
    : `共 ${grouped(found.length)} 折，部分折的训练时段与测试时段重叠，评分可能偏高。`
}

/**
 * 生成训练与测试切分顺序说明文本。
 * @param found 区段记录列表
 */
function splitNote(found: readonly SegmentRead[]): string {
  if (found.some((one) => one.tone === 'shuffled')) {
    return '两段是随机打乱切出来的，时间上互相交错。'
  }
  const trained = found.find((one) => one.tone === 'primary')?.until ?? null
  const tested = found.find((one) => one.tone === 'secondary')?.since ?? null
  if (trained === null || tested === null) return ''
  return tested >= trained
    ? `测试段全部位于训练段之后，起始时间为 ${formatLocalMinute(tested)}（本机时区）。`
    : `测试段与训练段存在时间重叠，测试段起始时间 ${formatLocalMinute(tested)} 位于训练段内。`
}

const orderNote = computed(() => {
  if (folds.value.length > 0) return foldNote(folds.value)
  return scale.value === 'time' ? splitNote(segments.value) : ''
})

/**
 * 生成时间区间宽度与业务时区说明文本。
 * @param bucketMs 单个时间区间毫秒数
 * @param minutes 业务时区偏移分钟数
 */
function bucketFact(bucketMs: number | null, minutes: number): string {
  if (bucketMs !== null) {
    return `按业务时区 ${tzText(minutes)} 划分时间区间，每个区间为 ${spanText(bucketMs)}（${grouped(bucketMs)} 毫秒）。`
  }
  return `业务时区 ${tzText(minutes)}。`
}

/**
 * 生成实际数据覆盖时段说明文本。
 * @param since 实际起始时间戳
 * @param until 实际结束时间戳
 */
function coverFact(since: number | null, until: number | null): string {
  return since === null || until === null
    ? '当前步骤未提供实际数据覆盖时段。'
    : `实际覆盖时段为 ${formatLocalMinute(since)} 至 ${formatLocalMinute(until)}，已从 UTC 转换为本机时区。`
}

/**
 * 生成请求时段及与实际起点的差异说明文本。
 * @param asked 请求时段起止时间戳
 * @param since 实际起始时间戳
 */
function askedFact(
  asked: { low: number; high: number },
  since: number | null,
): string {
  const late =
    since === null || since <= asked.low
      ? ''
      : `，实际开始时间晚于请求开始时间 ${spanText(since - asked.low)}`
  return `请求时段为 ${formatLocalMinute(asked.low)} 至 ${formatLocalMinute(asked.high)}${late}。`
}

/**
 * 生成数据断档数量与缺失行数说明文本。
 * @param holes 断档段数
 * @param lost 合计缺失行数
 * @param hasOccupancy 是否提供占用率信息
 */
function gapFact(holes: number, lost: number, hasOccupancy: boolean): string {
  if (holes > 0) {
    return `${grouped(holes)} 段断档${lost > 0 ? `，合计缺 ${grouped(lost)} 行` : ''}。`
  }
  return hasOccupancy ? '整段没有断档。' : ''
}

const hasTime = computed(() => {
  const { bucketMs, occupancy } = axis.value
  return (
    bucketMs !== null ||
    sinceMs.value !== null ||
    untilMs.value !== null ||
    occupancy.length > 0 ||
    segments.value.length > 0 ||
    gaps.value.length > 0
  )
})

const facts = computed<string[]>(() => {
  if (!hasTime.value) return ['当前步骤未提供时间轴信息。']
  const made: string[] = []
  const { bucketMs, tzOffsetMinutes, occupancy } = axis.value
  if (bucketMs !== null || scale.value === 'time') {
    made.push(bucketFact(bucketMs, tzOffsetMinutes))
  }
  if (scale.value === 'time') {
    made.push(coverFact(sinceMs.value, untilMs.value))
  }
  const asked = span.value
  if (asked !== null) made.push(askedFact(asked, sinceMs.value))
  made.push(...boundaryFacts.value)
  const gapped = gapFact(gaps.value.length, missing.value, occupancy.length > 0)
  if (gapped !== '') made.push(gapped)
  if (occupancy.length > 0) {
    const mean = occupancy.reduce((sum, one) => sum + one, 0) / occupancy.length
    made.push(`平均占用率 ${percentText(mean * 100)}（按中位采集间隔折算）。`)
  }
  if (orderNote.value !== '') made.push(orderNote.value)
  return made
})

const limits = computed<string[]>(() => {
  const made: string[] = []
  if (gaps.value.length >= MAX_GAPS) {
    made.push(`已达到断档显示上限（${MAX_GAPS} 段），可能还有其他断档未显示。`)
  }
  if (segments.value.length >= MAX_SEGMENTS) {
    made.push(
      `已达到区段显示上限（${MAX_SEGMENTS} 段），可能还有其他区段未显示。`,
    )
  }
  return made
})
</script>

<template>
  <section class="dt-ml-axis">
    <p class="dt-ml-axis__title">{{ props.block.title }}</p>
    <TimelineBand
      v-if="rows.length > 0"
      :rows="rows"
      :scale="scale"
      :span="span"
    />
    <p v-for="text in facts" :key="text" class="dt-ml-axis__fact">{{ text }}</p>
    <p v-for="text in limits" :key="text" class="dt-ml-axis__limit">
      {{ text }}
    </p>
    <BlockNotes :payload="props.block.payload" />
  </section>
</template>

<style scoped lang="scss">
.dt-ml-axis {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;

  &__title {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
  }

  &__fact,
  &__limit {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__limit {
    color: var(--text-primary);
  }
}
</style>
