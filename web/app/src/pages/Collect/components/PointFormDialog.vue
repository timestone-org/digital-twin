<script setup lang="ts">
/**
 * @fileoverview 新建 / 编辑单个点位。
 *
 * ⚠ 编码只在新建时定：它是点位的身份，历史按它归档。改编码等于换一个新点位，
 * 旧曲线归旧编码（docs/COLLECT_DESIGN.md §2）。所以编辑面上没有它。
 *
 * ⚠ 寻址串是**可改的配置**：同一个物理测点换协议只改这里，历史是连续的一条。
 * 改完后端会重新问一次现场，结论如实回给用户。
 */
import { computed, ref, watch } from 'vue'
import type {
  CollectDataType,
  CollectPoint,
  CollectPointItemInput,
  CollectPointUpdateInput,
  CollectProtocol,
  DtNumberRange,
  DtSelectOption,
} from '@dt/contracts'
import {
  COLLECT_DATA_TYPES,
  COLLECT_MIN_ARCHIVE_HEARTBEAT_MS,
  COLLECT_MIN_INTERVAL_MS,
} from '@dt/contracts'
import {
  DtButton,
  DtField,
  DtInput,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { useFormDirty } from '@/composables/useFormDirty'
import { validateHttpPointer } from '../scripts/httpPointMapping'
import { pointCodeProblem } from '../scripts/pointCode'
import { checkModbusAddress } from '../scripts/modbusAddress'
import { checkS7Address } from '../scripts/s7Address'
import S7AddressBuilder from './S7AddressBuilder.vue'

const props = defineProps<{
  modelValue: boolean
  point: CollectPoint | null
  protocol?: CollectProtocol | undefined
  /** 新建在途时为真：保存按钮转圈，弹窗不许关。 */
  busy?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  create: [item: CollectPointItemInput]
  update: [input: CollectPointUpdateInput]
}>()

const DATA_TYPES: readonly DtSelectOption[] = [
  { value: 'float', label: '浮点数' },
  { value: 'int', label: '整数' },
  { value: 'bool', label: '布尔' },
  { value: 'string', label: '字符串' },
]

const SAMPLING_RANGE: DtNumberRange = {
  min: COLLECT_MIN_INTERVAL_MS,
  step: 100,
}
const DEADBAND_RANGE: DtNumberRange = { min: 0, step: 0.1, precision: 3 }
const HEARTBEAT_RANGE: DtNumberRange = {
  min: COLLECT_MIN_ARCHIVE_HEARTBEAT_MS,
  step: 1000,
}
// 下限是 0 而不是 1：0 是「跟随全局策略」这一档的表达，后端收到的是 null
const RETENTION_RANGE: DtNumberRange = { min: 0, step: 1 }

const isEdit = computed(() => props.point !== null)

const code = ref('')
const name = ref('')
const description = ref('')
const address = ref('')
const dataType = ref<CollectDataType>('float')
const unit = ref('')
const samplingIntervalMs = ref<number | undefined>(1000)
const deadband = ref<number | undefined>(0)
const archiveEnabled = ref(true)
const archiveMaxIntervalMs = ref<number | undefined>(60_000)
/** 0 表示跟随全局保留策略。后端用 null 表达同一件事。 */
const retentionDays = ref<number | undefined>(0)

const error = ref<string | null>(null)

// ⚠ 填了一半误点遮罩就全没了；脏着时由 DtModal 拦下误关
const { isDirty } = useFormDirty(
  [
    code,
    name,
    description,
    address,
    dataType,
    unit,
    samplingIntervalMs,
    deadband,
    archiveEnabled,
    archiveMaxIntervalMs,
    retentionDays,
  ],
  () => props.modelValue,
)

interface FormValues {
  code: string
  name: string
  description: string
  address: string
  dataType: CollectDataType
  unit: string
  samplingIntervalMs: number
  deadband: number
  archiveEnabled: boolean
  archiveMaxIntervalMs: number
  retentionDays: number
}

const DEFAULTS: FormValues = {
  code: '',
  name: '',
  description: '',
  address: '',
  dataType: 'float',
  unit: '',
  samplingIntervalMs: 1000,
  deadband: 0,
  archiveEnabled: true,
  archiveMaxIntervalMs: 60_000,
  retentionDays: 0,
}

/** 表单的初始取值：编辑时来自点位，新建时用默认值。 */
function valuesOf(target: CollectPoint | null): FormValues {
  if (target === null) return { ...DEFAULTS }
  return {
    code: target.code,
    name: target.name,
    description: target.description ?? '',
    address: target.address,
    dataType: target.data_type,
    unit: target.unit ?? '',
    samplingIntervalMs: target.sampling_interval_ms,
    deadband: target.deadband,
    archiveEnabled: target.archive_enabled,
    archiveMaxIntervalMs: target.archive_max_interval_ms,
    retentionDays: target.archive_retention_days ?? 0,
  }
}

function reset(): void {
  const values = valuesOf(props.point)
  error.value = null
  code.value = values.code
  name.value = values.name
  description.value = values.description
  address.value = values.address
  dataType.value = values.dataType
  unit.value = values.unit
  samplingIntervalMs.value = values.samplingIntervalMs
  deadband.value = values.deadband
  archiveEnabled.value = values.archiveEnabled
  archiveMaxIntervalMs.value = values.archiveMaxIntervalMs
  retentionDays.value = values.retentionDays
}

watch(
  () => [props.modelValue, props.point] as const,
  ([open]) => {
    if (open) reset()
  },
  { immediate: true },
)

const modbus = computed(() =>
  props.protocol === 'modbus_tcp' ? checkModbusAddress(address.value) : null,
)
const s7 = computed(() =>
  props.protocol === 's7' ? checkS7Address(address.value) : null,
)
const derivedType = computed(
  () => modbus.value?.dataType ?? s7.value?.dataType ?? null,
)
const isTypeLocked = computed(() => modbus.value !== null || s7.value !== null)
const effectiveType = computed(() => derivedType.value ?? dataType.value)
/**
 * DtSelect 只认 `string`；越界取值落回 float 而不是断言过去——
 * 断言会让一个后端不认识的类型一路发出去，换回一个说不清字段的 422。
 */
const dataTypeValue = computed<string>({
  get: () => (isTypeLocked.value ? (derivedType.value ?? '') : dataType.value),
  set: (next) => {
    dataType.value = COLLECT_DATA_TYPES.find((type) => type === next) ?? 'float'
  },
})

/** 死区只对数值型有意义：布尔与字符串上它永远不触发。 */
const isNumeric = computed(
  () => effectiveType.value === 'float' || effectiveType.value === 'int',
)

const addressProblem = computed(() =>
  props.protocol === 'http'
    ? validateHttpPointer(address.value.trim())
    : (modbus.value?.error ?? s7.value?.error ?? null),
)

function validate(): string | null {
  if (!isEdit.value) {
    const problem = pointCodeProblem(code.value.trim())
    if (problem !== null) return problem
  }
  if (name.value.trim() === '') return '请填写名称'
  if (address.value.trim() === '') return '请填写寻址串'
  const problem = addressProblem.value
  if (problem !== null) return problem
  const numbers = numberFields()
  if (typeof numbers === 'string') return numbers
  if (numbers.sampling < COLLECT_MIN_INTERVAL_MS)
    return `采样周期不能小于 ${COLLECT_MIN_INTERVAL_MS} 毫秒`
  return null
}

/** 显示着的框照实取；藏起来的框清空了也按默认值算，不拿看不见的框报错。 */
function shownOr(
  isShown: boolean,
  value: number | undefined,
  fallback: number,
): number | undefined {
  return isShown ? value : (value ?? fallback)
}

/** 数字框的取值；清空的框是 undefined，给出要补填的那一项。 */
function numberFields() {
  const archived = archiveEnabled.value
  const sampling = samplingIntervalMs.value
  const band = isNumeric.value
    ? shownOr(archived, deadband.value, DEFAULTS.deadband)
    : 0
  const heartbeat = shownOr(
    archived,
    archiveMaxIntervalMs.value,
    DEFAULTS.archiveMaxIntervalMs,
  )
  const retention = shownOr(
    archived,
    retentionDays.value,
    DEFAULTS.retentionDays,
  )
  if (sampling === undefined) return '请填写采样周期'
  if (band === undefined) return '请填写归档死区'
  if (heartbeat === undefined) return '请填写归档心跳'
  if (
    !Number.isInteger(heartbeat) ||
    heartbeat < COLLECT_MIN_ARCHIVE_HEARTBEAT_MS
  )
    return '归档心跳必须是正整数毫秒'
  if (retention === undefined) return '请填写保留天数'
  return { sampling, band, heartbeat, retention }
}

function close(open: boolean): void {
  if (!open && props.busy === true) return
  emit('update:modelValue', open)
}

function submit(): void {
  if (props.busy === true) return
  const problem = validate()
  error.value =
    problem === modbus.value?.error || problem === s7.value?.error
      ? null
      : problem
  const numbers = numberFields()
  if (problem !== null || typeof numbers === 'string') return
  const shared = {
    name: name.value.trim(),
    description: description.value.trim() || null,
    address: address.value.trim(),
    data_type: effectiveType.value,
    unit: unit.value.trim() === '' ? null : unit.value.trim(),
    sampling_interval_ms: numbers.sampling,
    deadband: numbers.band,
    archive_enabled: archiveEnabled.value,
    archive_max_interval_ms: numbers.heartbeat,
    archive_retention_days: numbers.retention > 0 ? numbers.retention : null,
  }
  if (props.point === null)
    emit('create', { code: code.value.trim(), ...shared })
  else emit('update', shared)
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :dirty="isDirty"
    :title="isEdit ? '编辑点位' : '新建点位'"
    width="48rem"
    @update:model-value="close"
  >
    <div class="dt-form-grid">
      <DtNotice v-if="error" intent="danger" icon="alert-circle">
        {{ error }}
      </DtNotice>

      <DtField
        label="点位编码"
        required
        help="点位编码与数据源共同标识一个点位，用于关联历史数据和大屏绑定。"
        hint="同一数据源内唯一，创建后不可修改。"
      >
        <DtInput
          v-model="code"
          class="font-mono"
          :disabled="isEdit"
          placeholder="如：outlet_temp"
        />
      </DtField>

      <DtField label="点位名称" required>
        <DtInput v-model="name" placeholder="如：出口温度" />
      </DtField>

      <DtField
        label="点位描述"
        class="dt-form-grid__wide"
        hint="可填写设备、位置、用途及常用名称，便于语义检索。"
      >
        <DtInput
          v-model="description"
          :maxlength="1000"
          placeholder="如：一号机出风口温度，也称送风温度"
        />
      </DtField>

      <S7AddressBuilder
        v-if="protocol === 's7'"
        v-model="address"
        class="dt-form-grid__wide"
      />

      <DtField
        v-else
        label="寻址串"
        help="采集协议用于定位数据的地址。修改地址后，系统仍按原点位编码关联历史数据。"
        :error="address.trim() && modbus?.error ? modbus.error : undefined"
        class="dt-form-grid__wide"
        required
        :hint="
          protocol === 'modbus_tcp'
            ? '零基偏移：holding|input:偏移:uint16|int16|uint32|int32|float32|float64，或 coil|discrete:偏移:bool。'
            : protocol === 'http'
              ? 'JSON Pointer：/data/0/value；~0 表示 ~，~1 表示 /；根标量用 $。多个点位共享同一次接口响应。'
              : '请输入 OPC UA 节点标识（NodeId）。'
        "
      >
        <DtInput
          v-model="address"
          class="font-mono"
          :placeholder="
            protocol === 'modbus_tcp'
              ? 'holding:0:float32'
              : protocol === 'http'
                ? '/data/0/value'
                : 'ns=2;s=Plant1.OutletTemp'
          "
        />
      </DtField>

      <div class="dt-form-grid dt-form-grid__wide">
        <DtField
          label="数据类型"
          :hint="isTypeLocked ? '由寻址串中的解码类型决定。' : undefined"
        >
          <DtSelect
            v-model="dataTypeValue"
            :options="DATA_TYPES"
            :disabled="isTypeLocked"
          />
        </DtField>
        <DtField label="单位">
          <DtInput v-model="unit" placeholder="如：℃" />
        </DtField>
      </div>

      <div class="dt-form-grid dt-form-grid__wide">
        <DtField label="采样周期（毫秒）">
          <DtNumberInput v-model="samplingIntervalMs" :range="SAMPLING_RANGE" />
        </DtField>
      </div>

      <DtField label="归档">
        <DtSwitch v-model="archiveEnabled" label="启用历史归档" />
      </DtField>

      <div v-if="archiveEnabled" class="dt-form-grid dt-form-grid__wide">
        <!-- 死区只在归档准入里用，不影响实时值的刷新 -->
        <DtField
          v-if="isNumeric"
          label="归档死区"
          help="数值与上次归档值的差值绝对值超过死区时，系统记录新值。质量变化或心跳到期也会触发归档。"
          hint="设为 0 时，数值变化即归档。"
        >
          <DtNumberInput v-model="deadband" :range="DEADBAND_RANGE" />
        </DtField>
        <DtField
          label="归档心跳（毫秒）"
          help="读数稳定时的归档间隔。即使数值未变化，在线订阅的点位也会按此间隔补记，便于区分稳定读数与数据中断。"
        >
          <DtNumberInput
            v-model="archiveMaxIntervalMs"
            :range="HEARTBEAT_RANGE"
          />
        </DtField>
        <DtField label="保留天数" hint="设为 0 时使用全局保留策略。">
          <DtNumberInput v-model="retentionDays" :range="RETENTION_RANGE" />
        </DtField>
      </div>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy ?? false"
        @click="close(false)"
      >
        取消
      </DtButton>
      <DtButton :loading="busy ?? false" @click="submit">保存</DtButton>
    </template>
  </DtModal>
</template>
