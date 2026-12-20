<script setup lang="ts">
/** @fileoverview 数据绑定来源详情表单，按来源类型编辑实时点位、常量、派生运算、点位历史或台账配置。 */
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
  /** 同节点内其它槽的 fieldKey，供派生绑定选择输入。 */
  siblingKeys: readonly string[]
}>()

const emit = defineEmits<{
  write: [binding: BindingPayload]
  pick: []
}>()

// 派生运算下拉选项
const OP_OPTIONS: readonly DtSelectOption[] = COMPUTE_OPS.map((op) => ({
  value: op,
  label: op,
}))

// 聚合方式显示名称映射
const AGGREGATE_LABELS: Record<string, string> = {
  avg: '平均值',
  max: '最大值',
  min: '最小值',
  sum: '求和',
  count: '样本数',
}

const DEFAULT_AGGREGATE = 'avg' // 聚合方式默认值

// 聚合方式下拉选项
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

/**
 * 写回常量绑定值。
 * @param value 常量值，为空时传 null
 */
function writeStatic(value: unknown): void {
  emit('write', { ...props.binding, staticValueJson: value })
}

/**
 * 写回派生绑定的运算类型与输入字段列表。
 * @param op 运算类型
 * @param inputs 参与运算的字段键列表
 */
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

/**
 * 更新派生绑定的运算类型。
 * @param raw 下拉选中的运算类型标识
 */
function writeOp(raw: string): void {
  const op = COMPUTE_OPS.find((item) => item === raw)
  if (op === undefined) return
  writeCompute(op, [...computeInputs.value])
}

/**
 * 切换指定字段是否参与派生运算。
 * @param key 字段键
 * @param on 是否选中
 */
function toggleInput(key: string, on: boolean): void {
  const next = on
    ? [...computeInputs.value, key]
    : computeInputs.value.filter((item) => item !== key)
  const op: ComputeOp = props.binding.computeJson?.op ?? 'sum'
  writeCompute(op, next)
}

/** 点位历史绑定的详情配置；非该来源时为 null。 */
const archiveDetail = computed<ArchiveBindingDetail | null>(() => {
  const detail = props.binding.detailJson
  return detail !== null && 'nodeKey' in detail ? detail : null
})

/** 点位历史绑定对应的点位标识。 */
const archiveNodeKey = computed(() => archiveDetail.value?.nodeKey ?? '')

/** 点位历史分桶使用的 IANA 时区。 */
const archiveTimezone = computed(() => archiveDetail.value?.timezone ?? '')

/** 点位历史分桶时区的校验错误信息。 */
const archiveTimezoneError = computed<string | undefined>(() => {
  const timezone = archiveTimezone.value
  return timezone === '' || isValidIanaTimezone(timezone)
    ? undefined
    : '请输入有效的 IANA 时区'
})

/** 聚合间隔下拉当前选中的档位。 */
const bucketValue = computed(
  () => archiveDetail.value?.interval ?? TREND_BUCKET_AUTO,
)

/** 当前相对时间范围下可选的聚合间隔档位。 */
const bucketOptions = computed<DtSelectOption[]>(() => {
  const windowMs = windowToMs(window.value)
  return trendBucketChoices(windowMs).map((one) => ({
    value: one.value,
    label: one.label,
    disabled: isBucketOutOfReach(windowMs, one.value),
  }))
})

/** 聚合方式下拉当前选中的档位。 */
const aggregateValue = computed(() => archiveDetail.value?.aggregate ?? '')

const datasetDetail = computed<DatasetBindingDetail | null>(() => {
  const detail = props.binding.detailJson
  return detail !== null && 'datasetKey' in detail ? detail : null
})
const datasetKey = computed(() => datasetDetail.value?.datasetKey ?? '')
const datasetTimezone = computed(() => datasetDetail.value?.timezone ?? '')
const datasetTimezoneError = computed(() =>
  datasetTimezone.value === '' || isValidIanaTimezone(datasetTimezone.value)
    ? undefined
    : '请输入有效的 IANA 时区',
)

/**
 * 更新当前来源绑定的相对时间范围。
 * @param text 相对时间范围文本
 */
function writeWindow(text: string): void {
  const range = { lastWindow: text }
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
 * 写回点位历史绑定的时间范围与聚合参数。
 * @param range 时间范围
 * @param interval 聚合间隔，自动档传 undefined
 * @param aggregate 聚合方式，使用默认档时传 undefined
 * @param timezone 分桶时区，使用默认时区时传 undefined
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
 * 更新点位历史绑定的聚合间隔。
 * @param raw 下拉选中的档位标识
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
 * 更新点位历史绑定的聚合方式；无法识别的值回退为默认档。
 * @param raw 下拉选中的档位标识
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

/**
 * 更新点位历史绑定的分桶时区；留空恢复默认时区。
 * @param raw 时区输入文本
 */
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

/**
 * 更新台账绑定选中的列标识。
 * @param key 台账列标识
 */
function writeDatasetKey(key: string): void {
  writeDataset(
    key,
    datasetDetail.value?.range ?? {},
    datasetDetail.value?.timezone,
  )
}

/**
 * 更新台账绑定的自然日时区。
 * @param raw 时区输入文本
 */
function writeDatasetTimezone(raw: string): void {
  writeDataset(datasetKey.value, datasetDetail.value?.range ?? {}, raw.trim())
}

/**
 * 写回台账绑定配置详情。
 * @param datasetKey 台账列标识
 * @param range 时间范围
 * @param timezone 自然日时区
 */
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
