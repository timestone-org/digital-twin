<script setup lang="ts">
/**
 * @fileoverview 一条绑定按来源种类要填的那几项。
 * ⚠ 常量的 `0` / `false` / `''` 都是合法取值：清空输入写的是 `null`（= 没配过），
 * 不许把 falsy 当成「没配」，否则一整屏的零值会消失。
 * ⚠ 五种来源**逐档显式列出**，末尾那一档是「没有认出的来源」而不是某一种来源：
 * 用 `v-else` 兜底的话，再加一种来源会安静地画成上一种的表单，
 * 用户填得完、也存得下，只是存的是另一种来源的字段。契约测试逐档钉死。
 * ⚠ 聚合间隔与聚合方式只适用于点位历史；台账时区仅用于自然日边界。
 * ⚠ 前两项的说法与趋势分析页逐字一致：同一件事在两个页面上长得不一样，用户
 * 会以为它们是两回事。
 */
import type {
  ArchiveBindingDetail,
  BindingPayload,
  BindingSpec,
  CollectAggregate,
  ComputeOp,
  DatasetBindingDetail,
  DtSelectOption,
  HistoryTimeRange,
} from '@dt/contracts'
import { COLLECT_AGGREGATES, COMPUTE_OPS } from '@dt/contracts'
import {
  DtCheckbox,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { computed } from 'vue'

import { windowToMs } from '@/api/pointHistories'
import { isBucketOutOfReach } from '@/api/pointSeries'
import { isValidIanaTimezone } from '@/features/dashboard/moduleConfigIssues'
import {
  TREND_BUCKET_AUTO,
  trendBucketChoices,
} from '@/features/trend/trendBucket'
import { DEFAULT_CALENDAR_TIMEZONE } from '@/utils/calendarDay'
import DatasetRefField from './DatasetRefField.vue'
import PointRefField from './PointRefField.vue'

const props = defineProps<{
  spec: BindingSpec
  binding: BindingPayload
  /** 同节点内其它槽的 fieldKey，派生绑定从中挑输入。 */
  siblingKeys: readonly string[]
}>()

const emit = defineEmits<{
  write: [binding: BindingPayload]
  pick: []
}>()

const OP_OPTIONS: readonly DtSelectOption[] = COMPUTE_OPS.map((op) => ({
  value: op,
  label: op,
}))

/** 各档折算的说法。⚠ 与 `COLLECT_AGGREGATES` 一一对应，少一条就是下拉里少一项。 */
const AGGREGATE_LABELS: Record<string, string> = {
  avg: '平均值',
  max: '最大值',
  min: '最小值',
  sum: '求和',
  count: '样本数',
}

/** 服务端的聚合缺省档（`schemas/history.py` 的 `aggregate` 默认值）。 */
const DEFAULT_AGGREGATE = 'avg'

const AGGREGATE_OPTIONS: readonly DtSelectOption[] = [
  {
    value: '',
    label: `默认（${AGGREGATE_LABELS[DEFAULT_AGGREGATE] ?? DEFAULT_AGGREGATE}）`,
  },
  ...COLLECT_AGGREGATES.map((value) => ({
    value,
    label: AGGREGATE_LABELS[value] ?? value,
  })),
]

const staticText = computed(() =>
  typeof props.binding.staticValueJson === 'string'
    ? props.binding.staticValueJson
    : '',
)
const staticNumber = computed(() =>
  typeof props.binding.staticValueJson === 'number'
    ? props.binding.staticValueJson
    : undefined,
)
const staticBoolean = computed(() => props.binding.staticValueJson === true)

const computeInputs = computed<readonly string[]>(
  () => props.binding.computeJson?.inputs ?? [],
)
const computeOp = computed<string>(() => props.binding.computeJson?.op ?? 'sum')
const selectableSiblingKeys = computed<readonly string[]>(() =>
  props.siblingKeys.filter((key) => key !== props.binding.fieldKey),
)

const window = computed(() => props.binding.detailJson?.range.lastWindow ?? '')

function writeStatic(value: unknown): void {
  emit('write', { ...props.binding, staticValueJson: value })
}

function writeCompute(op: ComputeOp, inputs: string[]): void {
  const precision = props.binding.computeJson?.precision
  emit('write', {
    ...props.binding,
    computeJson: {
      op,
      inputs,
      ...(precision !== undefined ? { precision } : {}),
    },
  })
}

function writeOp(raw: string): void {
  const op = COMPUTE_OPS.find((item) => item === raw)
  if (op === undefined) return
  writeCompute(op, [...computeInputs.value])
}

function toggleInput(key: string, on: boolean): void {
  const next = on
    ? [...computeInputs.value, key]
    : computeInputs.value.filter((item) => item !== key)
  const op: ComputeOp = props.binding.computeJson?.op ?? 'sum'
  writeCompute(op, next)
}

/** 点位历史那一支的取数说明；这条绑定不是那一支时给 null。 */
const archiveDetail = computed<ArchiveBindingDetail | null>(() => {
  const detail = props.binding.detailJson
  return detail !== null && 'nodeKey' in detail ? detail : null
})

/** 点位历史那一支的点位身份；这条绑定不是那一支时给空串。 */
const archiveNodeKey = computed(() => archiveDetail.value?.nodeKey ?? '')

/** 点位历史分桶使用的 IANA 时区；空串表示跟随服务端缺省。 */
const archiveTimezone = computed(() => archiveDetail.value?.timezone ?? '')

/** 分桶时区的即时校验；空串是有效的“跟随服务端缺省”。 */
const archiveTimezoneError = computed<string | undefined>(() => {
  const timezone = archiveTimezone.value
  return timezone === '' || isValidIanaTimezone(timezone)
    ? undefined
    : '请输入有效的 IANA 时区'
})

/** 桶宽下拉当前选中的那一档；没配过就是自动档。 */
const bucketValue = computed(
  () => archiveDetail.value?.interval ?? TREND_BUCKET_AUTO,
)

/**
 * 当前相对窗下的桶宽档位。
 * ⚠ 够不着的那几档禁掉而不是藏掉：藏掉会让人以为只看得到这么细，而实际上
 * 把相对窗缩小一点就选得上了。
 * ⚠ 判据是「取数要切几段」而不是「一次问得下几个桶」：长窗配细档是切段问的，
 * 按一次的桶数判会把一年窗的日桶也禁掉——而一年日历本来就是一格一天，退到
 * 两天一格之后有一半格子是空的，且空格与「那几天真停机」长得一模一样。
 */
const bucketOptions = computed<DtSelectOption[]>(() => {
  const windowMs = windowToMs(window.value)
  return trendBucketChoices(windowMs).map((one) => ({
    value: one.value,
    label: one.label,
    disabled: isBucketOutOfReach(windowMs, one.value),
  }))
})

/** 聚合下拉当前选中的那一档；空串即没配过、跟服务端缺省走。 */
const aggregateValue = computed(() => archiveDetail.value?.aggregate ?? '')

const datasetDetail = computed<DatasetBindingDetail | null>(() => {
  const detail = props.binding.detailJson
  return detail !== null && 'datasetKey' in detail ? detail : null
})
const datasetKey = computed(() => datasetDetail.value?.datasetKey ?? '')
// 留空 = 跟缺省走；缺省只当占位符显示，不当值填回——否则一清空就被立刻填回去
const datasetTimezone = computed(() => datasetDetail.value?.timezone ?? '')
const datasetTimezoneError = computed(() =>
  datasetTimezone.value === '' || isValidIanaTimezone(datasetTimezone.value)
    ? undefined
    : '请输入有效的 IANA 时区',
)

function writeWindow(text: string): void {
  const range = { lastWindow: text }
  // ⚠ 按当前来源写回对应的那一支，绝不「保留原样只换 range」：换过来源之后
  // 原来那一支的身份串还躺在 detailJson 里，原样带过去就是拿点位身份当台账
  // 列身份用，取数永远落空而界面上什么都看不出来
  if (props.binding.sourceKind === 'dataset') {
    writeDataset(datasetKey.value, range, datasetDetail.value?.timezone)
    return
  }
  writeArchive(
    range,
    archiveDetail.value?.interval,
    archiveDetail.value?.aggregate,
    archiveDetail.value?.timezone,
  )
}

/**
 * 写回点位历史那一支。分桶口径逐项带上，缺席的键一个都不写。
 * ⚠ 换一项要把另外几项一起带回去：漏了的表现是「改一下相对窗，桶宽和聚合档
 * 自己变回默认」——存得下、没有报错，只是曲线安静地换了口径。
 * @param range 时间范围
 * @param interval 桶宽，自动档给 undefined
 * @param aggregate 聚合档位，跟服务端缺省走时给 undefined
 * @param timezone 日界对齐时区，跟服务端缺省走时给 undefined
 */
function writeArchive(
  range: HistoryTimeRange,
  interval: string | undefined,
  aggregate: CollectAggregate | undefined,
  timezone: string | undefined,
): void {
  const detailJson: ArchiveBindingDetail = {
    nodeKey: archiveNodeKey.value || (props.binding.nodeKey ?? ''),
    range,
  }
  if (interval !== undefined) detailJson.interval = interval
  if (aggregate !== undefined) detailJson.aggregate = aggregate
  const normalizedTimezone = timezone?.trim()
  if (normalizedTimezone) detailJson.timezone = normalizedTimezone
  emit('write', { ...props.binding, detailJson })
}

/**
 * 换桶宽。
 * ⚠ 自动档写成「没有这个键」而不是存一个 `auto` 进去：档位口径以后变了，
 * 存下来的那个字面量会把这条绑定永久钉在旧口径上。
 * @param raw 下拉选中的档
 */
function writeInterval(raw: string): void {
  const detail = archiveDetail.value
  const interval = raw === TREND_BUCKET_AUTO ? undefined : raw
  writeArchive(
    detail?.range ?? {},
    interval,
    detail?.aggregate,
    detail?.timezone,
  )
}

/**
 * 换聚合档位。认不出的取值按「跟服务端缺省走」处理，不硬喂给接口换一个 422。
 * @param raw 下拉选中的档
 */
function writeAggregate(raw: string): void {
  const detail = archiveDetail.value
  const aggregate = COLLECT_AGGREGATES.find((one) => one === raw)
  writeArchive(
    detail?.range ?? {},
    detail?.interval,
    aggregate,
    detail?.timezone,
  )
}

/** 更新点位历史分桶的时区；留空恢复服务端缺省。 */
function writeTimezone(raw: string): void {
  const detail = archiveDetail.value
  const timezone = raw.trim()
  writeArchive(
    detail?.range ?? {},
    detail?.interval,
    detail?.aggregate,
    timezone === '' ? undefined : timezone,
  )
}

/** 挑好台账列之后写回身份串，时间窗保持不变。 */
function writeDatasetKey(key: string): void {
  writeDataset(
    key,
    datasetDetail.value?.range ?? {},
    datasetDetail.value?.timezone,
  )
}

function writeDatasetTimezone(raw: string): void {
  writeDataset(datasetKey.value, datasetDetail.value?.range ?? {}, raw.trim())
}

function writeDataset(
  datasetKey: string,
  range: HistoryTimeRange,
  timezone: string | undefined,
): void {
  emit('write', {
    ...props.binding,
    detailJson: {
      datasetKey,
      range,
      ...(timezone ? { timezone } : {}),
    },
  })
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <template v-if="binding.sourceKind === 'opcua'">
      <PointRefField :node-key="binding.nodeKey ?? ''" @pick="emit('pick')" />
    </template>

    <template v-else-if="binding.sourceKind === 'static'">
      <DtNumberInput
        v-if="spec.dataType === 'number'"
        :model-value="staticNumber"
        :aria-label="`${spec.label}常量值`"
        size="sm"
        @update:model-value="writeStatic($event ?? null)"
      />
      <DtSwitch
        v-else-if="spec.dataType === 'boolean'"
        :model-value="staticBoolean"
        size="sm"
        :aria-label="spec.label"
        @update:model-value="writeStatic($event)"
      />
      <DtInput
        v-else
        :model-value="staticText"
        :aria-label="`${spec.label}常量值`"
        size="sm"
        placeholder="常量值"
        @update:model-value="writeStatic($event)"
      />
    </template>

    <template v-else-if="binding.sourceKind === 'computed'">
      <DtSelect
        label="运算"
        :model-value="computeOp"
        :options="OP_OPTIONS"
        size="sm"
        aria-label="运算"
        @update:model-value="writeOp"
      />
      <fieldset
        v-if="selectableSiblingKeys.length"
        class="m-0 min-w-0 border-0 p-0"
      >
        <legend class="mb-1.5 text-xs text-text-secondary">
          参与运算的字段
        </legend>
        <div class="dt-config-grid [overflow-wrap:anywhere]">
          <DtCheckbox
            v-for="key in selectableSiblingKeys"
            :key="key"
            :model-value="computeInputs.includes(key)"
            :label="key"
            size="sm"
            @update:model-value="toggleInput(key, $event)"
          />
        </div>
      </fieldset>
    </template>

    <template v-else-if="binding.sourceKind === 'archive'">
      <PointRefField :node-key="archiveNodeKey" @pick="emit('pick')" />
      <div class="dt-config-grid">
        <DtInput
          label="相对时间范围"
          help="从当前时间向前查询的时长。例如 1h 或 7d 分别表示最近 1 小时或 7 天。"
          :model-value="window"
          size="sm"
          placeholder="1h"
          @update:model-value="writeWindow"
        />
        <DtSelect
          label="聚合间隔"
          help="每个数据点对应的时间段。间隔越短，曲线保留的细节越多。可选间隔取决于查询时间范围。"
          :model-value="bucketValue"
          :options="bucketOptions"
          size="sm"
          aria-label="聚合间隔"
          @update:model-value="writeInterval"
        />
        <DtSelect
          label="聚合方式"
          help="将同一时间段内的多条读数汇总为一个值。例如选择平均值时，每个点表示该时段的平均读数。"
          :model-value="aggregateValue"
          :options="AGGREGATE_OPTIONS"
          size="sm"
          aria-label="聚合方式"
          @update:model-value="writeAggregate"
        />
        <DtInput
          label="分桶时区"
          help="按天汇总时，此时区决定每天的起止时间。请与日历热力模块的「时区」保持一致。留空时使用服务端默认时区。"
          :error="archiveTimezoneError"
          :model-value="archiveTimezone"
          size="sm"
          aria-label="分桶时区"
          placeholder="如 Asia/Shanghai"
          @update:model-value="writeTimezone"
        />
      </div>
    </template>

    <template v-else-if="binding.sourceKind === 'dataset'">
      <DatasetRefField :dataset-key="datasetKey" @pick="writeDatasetKey" />
      <div class="dt-config-grid">
        <DtInput
          label="相对时间范围"
          help="可输入 1h、7d 或 today。today 从指定时区的当日零点开始取数。"
          :model-value="window"
          size="sm"
          placeholder="1h"
          @update:model-value="writeWindow"
        />
        <DtInput
          v-if="window === 'today'"
          label="自然日时区"
          :model-value="datasetTimezone"
          :error="datasetTimezoneError"
          size="sm"
          aria-label="自然日时区"
          :placeholder="DEFAULT_CALENDAR_TIMEZONE"
          @update:model-value="writeDatasetTimezone"
        />
      </div>
    </template>

    <DtNotice v-else intent="danger" icon="alert-triangle">
      未识别绑定来源“{{ binding.sourceKind }}”，无法编辑此绑定。
    </DtNotice>
  </div>
</template>
