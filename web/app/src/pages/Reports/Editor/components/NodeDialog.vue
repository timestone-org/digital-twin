<script setup lang="ts">
/** @fileoverview 插入或配置正文里的数据内容：支持采集实时/归档、第三方 API 与台账多源混合。 */
import { useFormDirty } from '@/composables/useFormDirty'
import { computed, ref, watch } from 'vue'
import {
  DtButton,
  DtCheckbox,
  DtDisclosure,
  DtInput,
  DtModal,
  DtNotice,
  DtSegmented,
  DtSelect,
} from '@dt/ui'
import type { ReportBody, ReportDocument, ReportMetric } from '@dt/contracts'
import NodeDataFields from './NodeDataFields.vue'
import NodeExpressionField from './NodeExpressionField.vue'
import {
  AGGREGATIONS,
  BUCKETS,
  NODE_KINDS,
  ORDERS,
  PERIOD_OFFSETS,
  SUMMARIES,
  TIME_FORMATS,
  formError,
  formFromNode,
  hasOwnPeriodSource,
  isChartKind,
  isInlineKind,
  nodeFromForm,
  usesOwnPeriodSource,
  type NodeForm,
  type NodeKind,
} from '../scripts/nodeForm'
import { useReportSources } from '../scripts/useReportSources'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    metrics: ReportMetric[]
    apiSources?: NonNullable<ReportBody['api_sources']>
    collectSources?: NonNullable<ReportBody['collect_sources']>
    node?: ReportDocument | null
    initialKind?: NodeKind | null
  }>(),
  {
    apiSources: () => [],
    collectSources: () => [],
    node: null,
    initialKind: null,
  },
)
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  insert: [node: ReportDocument]
}>()

let rowCount = 0
/** 生成唯一的序列行标识。 */
function makeId(): string {
  rowCount += 1
  return `series-${rowCount}`
}

const form = ref<NodeForm>(formFromNode(null, makeId))
const offsetText = ref('0')
const sources = useReportSources(
  () => props.apiSources,
  () => props.collectSources,
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    const next = formFromNode(props.node, makeId)
    if (!props.node && props.initialKind) {
      next.kind = props.initialKind
      if (props.initialKind === 'pie' && next.xAxis === 'time') {
        next.xAxis = 'field'
      }
    }
    form.value = next
    offsetText.value = String(next.offset)
    sources.start()
  },
  { immediate: true },
)

const dirty = useFormDirty([form, offsetText], () => props.modelValue)
const problem = computed(() => {
  if (
    form.value.kind === 'dsTable' &&
    !hasOwnPeriodSource(form.value.source) &&
    (!/^-?\d+$/.test(offsetText.value.trim()) ||
      Math.abs(Number(offsetText.value.trim())) > 120)
  ) {
    return '报告期偏移应为 -120 至 120 的整数'
  }
  return formError(form.value)
})
const isInline = computed(() => isInlineKind(form.value.kind))
const isChart = computed(() => isChartKind(form.value.kind))
const ownPeriod = computed(() => usesOwnPeriodSource(form.value))
const kindOptions = computed(() => {
  const type = props.node?.type
  if (!type) return NODE_KINDS
  if (type === 'dsChart')
    return NODE_KINDS.filter((item) => isChartKind(item.value))
  return NODE_KINDS.filter((item) => item.value === type)
})

/** 合并更新节点表单状态。 @param value 局部表单字段 */
function patch(value: Partial<NodeForm>): void {
  form.value = { ...form.value, ...value }
}

/** 切换业务节点内容类型。 @param value 节点类型取值 */
function changeKind(value: string): void {
  const kind = NODE_KINDS.find((item) => item.value === value)?.value
  if (!kind) return
  const pie = kind === 'pie' && form.value.xAxis === 'time'
  patch({ kind, ...(pie ? { xAxis: 'field' } : {}) })
}

/** 选择预设的表格报告期偏移。 @param value 偏移取值 */
function selectTablePresetOffset(value: string): void {
  offsetText.value = value
  patch({ offset: Number(value) })
}

/** 更新表格报告期偏移输入文本。 @param value 输入文本 */
function updateTableOffsetText(value: string): void {
  offsetText.value = value
  const trimmed = value.trim()
  if (/^-?\d+$/.test(trimmed)) patch({ offset: Number(trimmed) })
}

/** 校验并提交节点配置。 */
function submit(): void {
  if (problem.value) return
  emit('insert', nodeFromForm(form.value, props.node))
  emit('update:modelValue', false)
}
</script>

<template>
  <DtModal
    width="54rem"
    :dirty="dirty.isDirty.value"
    :model-value="props.modelValue"
    :title="props.node ? '配置当前数据内容' : '插入数据内容'"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="dt-form-grid">
      <DtSegmented
        class="dt-form-grid__wide"
        :model-value="form.kind"
        :options="kindOptions"
        aria-label="内容类型"
        block
        @update:model-value="changeKind"
      />
      <template v-if="isInline">
        <NodeExpressionField
          :model-value="form.expression"
          :metrics="props.metrics"
          :conditional="form.kind === 'condText'"
          @update:model-value="patch({ expression: $event })"
        />
        <template v-if="form.kind === 'metricRef'">
          <DtInput
            :model-value="form.precision"
            label="小数位数（0–12）"
            size="sm"
            placeholder="留空则保留原精度"
            @update:model-value="patch({ precision: $event })"
          />
          <DtInput
            :model-value="form.unit"
            label="单位"
            size="sm"
            placeholder="如 kWh"
            @update:model-value="patch({ unit: $event })"
          />
        </template>
      </template>
      <template v-else>
        <DtInput
          class="dt-form-grid__wide"
          :model-value="form.title"
          :label="isChart ? '图表标题' : '表格标题'"
          size="sm"
          hint="显示在内容上方，Word 里同样是题注"
          @update:model-value="patch({ title: $event })"
        />
        <NodeDataFields
          :form="form"
          :sources="sources.options.value"
          :columns-of="sources.columnsOf"
          :label-of="sources.labelOf"
          :make-id="makeId"
          @patch="patch"
          @need="sources.ensure"
        />
        <DtNotice
          v-if="sources.error.value"
          class="dt-form-grid__wide"
          intent="danger"
        >
          {{ sources.error.value }}
        </DtNotice>
        <DtDisclosure
          class="dt-form-grid__wide"
          title="展示与取数选项"
          :default-open="false"
        >
          <div class="dt-form-grid">
            <template v-if="form.xAxis === 'time' || !isChart">
              <DtSelect
                :model-value="form.bucket"
                label="按时间归并"
                size="sm"
                :options="BUCKETS"
                @update:model-value="patch({ bucket: $event })"
              />
              <DtSelect
                :model-value="form.timeFormat"
                label="时间显示格式"
                size="sm"
                :options="TIME_FORMATS"
                @update:model-value="patch({ timeFormat: $event })"
              />
            </template>
            <DtSelect
              :model-value="form.agg"
              label="聚合方式"
              size="sm"
              :options="AGGREGATIONS"
              hint="归并、分类合并或按字段取值时使用"
              @update:model-value="patch({ agg: $event })"
            />
            <DtSelect
              :model-value="form.order"
              label="排列顺序"
              size="sm"
              :options="ORDERS"
              @update:model-value="patch({ order: $event })"
            />
            <template v-if="form.kind === 'dsTable'">
              <DtSelect
                :model-value="form.summary"
                label="表末汇总行"
                size="sm"
                :options="SUMMARIES"
                @update:model-value="patch({ summary: $event })"
              />
              <DtInput
                :model-value="form.precision"
                label="小数位数（0–12）"
                size="sm"
                @update:model-value="patch({ precision: $event })"
              />
              <DtCheckbox
                class="dt-form-grid__wide"
                :model-value="form.showTime"
                label="显示首列「时间」（关闭后减少一列，适合分类汇总或窄纸面）"
                @update:model-value="patch({ showTime: $event })"
              />
              <template v-if="!ownPeriod">
                <DtSelect
                  :model-value="
                    PERIOD_OFFSETS.some((o) => o.value === offsetText)
                      ? offsetText
                      : ''
                  "
                  label="常用报告期"
                  size="sm"
                  :options="PERIOD_OFFSETS"
                  @update:model-value="selectTablePresetOffset"
                />
                <DtInput
                  :model-value="offsetText"
                  label="报告期偏移（-120～120）"
                  size="sm"
                  @update:model-value="updateTableOffsetText"
                />
              </template>
            </template>
            <DtInput
              :model-value="form.limit"
              label="最多显示条数（1–1000）"
              size="sm"
              hint="超出时保留最新的数据并提示截断"
              @update:model-value="patch({ limit: $event })"
            />
            <DtInput
              v-if="!ownPeriod"
              :model-value="form.window"
              label="取数窗口"
              size="sm"
              hint="留空为整个报告期；如 24h、7d、12mo"
              @update:model-value="patch({ window: $event })"
            />
          </div>
        </DtDisclosure>
        <p
          v-if="ownPeriod"
          class="dt-form-grid__wide text-xs text-text-secondary"
        >
          采集与第三方 API 来源的报告期偏移与窗口已在对应数据来源卡片中配置。
        </p>
      </template>
      <p
        v-if="props.node"
        class="dt-form-grid__wide text-xs text-text-secondary"
      >
        应用后仅更新当前内容。保存并重新试算后即可在纸面查看最新数据。
      </p>
    </div>
    <template #footer>
      <span v-if="problem" class="mr-auto text-sm text-state-danger">
        {{ problem }}
      </span>
      <DtButton size="sm" :disabled="!!problem" @click="submit">
        {{ props.node ? '应用修改' : '插入正文' }}
      </DtButton>
    </template>
  </DtModal>
</template>
