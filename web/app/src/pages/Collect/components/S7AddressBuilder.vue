<script setup lang="ts">
/** @fileoverview 西门子 S7 点位寻址可视化构造器，支持按参数生成及经典记法识别转换。 */
import { computed, ref, watch } from 'vue'
import {
  DtButton,
  DtField,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtTag,
} from '@dt/ui'
import {
  S7_AREA_OPTIONS,
  S7_AREAS,
  S7_VALUE_KIND_OPTIONS,
  S7_VALUE_KINDS,
  checkS7Address,
  classicS7Label,
  formatS7Address,
  parseClassicS7Notation,
  type S7Area,
  type S7ValueKind,
} from '../scripts/s7Address'

const address = defineModel<string>({ required: true })

const area = ref<S7Area>('db')
const dbNumber = ref<number | undefined>(10)
const byteOffset = ref<number | undefined>(0)
const bitOffset = ref<number | undefined>(0)
const kind = ref<S7ValueKind>('float32')
const strLength = ref<number | undefined>(32)
const classicHint = ref<string | null>(null)
const isSyncingFromText = ref(false)

const checked = computed(() => checkS7Address(address.value))
const classicCandidate = computed(() =>
  checked.value.error !== null ? parseClassicS7Notation(address.value) : null,
)

/**
 * 将合法规范寻址串同步回各表单控件。
 * @param raw 原始寻址串
 */
function syncBuilderFromAddress(raw: string): void {
  const result = checkS7Address(raw)
  if (result.parsed === null) return
  isSyncingFromText.value = true
  area.value = result.parsed.area
  dbNumber.value = result.parsed.area === 'db' ? result.parsed.dbNumber : 10
  byteOffset.value = result.parsed.byteOffset
  bitOffset.value = result.parsed.bitOffset ?? 0
  kind.value = result.parsed.kind
  if (result.parsed.strLength !== null)
    strLength.value = result.parsed.strLength
  isSyncingFromText.value = false
}

watch(
  address,
  (next) => {
    syncBuilderFromAddress(next)
  },
  { immediate: true },
)

/** 根据当前控件配置生成并写回规范寻址串。 */
function pushToAddress(): void {
  if (isSyncingFromText.value) return
  classicHint.value = null
  const nextDb = Math.max(1, Math.min(65_535, Math.round(dbNumber.value ?? 1)))
  const nextByte = Math.max(
    0,
    Math.min(65_535, Math.round(byteOffset.value ?? 0)),
  )
  const nextBit = Math.max(0, Math.min(7, Math.round(bitOffset.value ?? 0)))
  const nextLen = Math.max(1, Math.min(200, Math.round(strLength.value ?? 32)))
  address.value = formatS7Address({
    area: area.value,
    dbNumber: nextDb,
    byteOffset: nextByte,
    bitOffset: kind.value === 'bool' ? nextBit : null,
    kind: kind.value,
    strLength:
      kind.value === 'string' || kind.value === 'char' ? nextLen : null,
  })
}

const areaValue = computed<string>({
  get: () => area.value,
  set: (value) => {
    area.value = S7_AREAS.find((one) => one === value) ?? 'db'
    pushToAddress()
  },
})

const kindValue = computed<string>({
  get: () => kind.value,
  set: (value) => {
    kind.value = S7_VALUE_KINDS.find((one) => one === value) ?? 'float32'
    pushToAddress()
  },
})

/** 数值配置变更后重新生成寻址串。 */
function onNumberChanged(): void {
  pushToAddress()
}

/** 将识别出的经典记法转换为规范寻址串并回填控件。 */
function applyClassicNotation(): void {
  const parsed = classicCandidate.value
  if (parsed === null) return
  area.value = parsed.area
  if (parsed.area === 'db') dbNumber.value = parsed.dbNumber
  byteOffset.value = parsed.byteOffset
  bitOffset.value = parsed.bitOffset ?? 0
  kind.value = parsed.kind
  if (parsed.strLength !== null) strLength.value = parsed.strLength
  address.value = formatS7Address(parsed)
  classicHint.value = parsed.ambiguousNote
}

const byteRangeText = computed(() => {
  const parsed = checked.value.parsed
  if (parsed === null) return ''
  if (parsed.kind === 'bool')
    return `Byte ${parsed.byteOffset} · Bit ${parsed.bitOffset ?? 0}`
  const end = parsed.byteOffset + parsed.byteSize - 1
  return `Byte ${parsed.byteOffset}..${end}（共 ${parsed.byteSize} 字节）`
})
</script>

<template>
  <div
    class="flex flex-col gap-3 rounded-md border border-border-subtle bg-surface-sunken/30 p-3"
  >
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <DtSelect
        v-model="areaValue"
        label="存储区"
        :options="S7_AREA_OPTIONS"
        aria-label="S7 存储区"
      />
      <DtField v-if="area === 'db'" label="DB 块编号" required>
        <DtNumberInput
          v-model="dbNumber"
          :range="{ min: 1, max: 65535, step: 1 }"
          aria-label="DB 块编号"
          @update:model-value="onNumberChanged"
        />
      </DtField>
      <DtField label="字节偏移" required>
        <DtNumberInput
          v-model="byteOffset"
          :range="{ min: 0, max: 65535, step: 1 }"
          aria-label="S7 字节偏移"
          @update:model-value="onNumberChanged"
        />
      </DtField>
    </div>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div class="sm:col-span-2">
        <DtSelect
          v-model="kindValue"
          label="PLC 数据类型"
          :options="S7_VALUE_KIND_OPTIONS"
          aria-label="S7 数据类型"
        />
      </div>
      <DtField v-if="kind === 'bool'" label="位偏移（0–7）" required>
        <DtNumberInput
          v-model="bitOffset"
          :range="{ min: 0, max: 7, step: 1 }"
          aria-label="S7 位偏移"
          @update:model-value="onNumberChanged"
        />
      </DtField>
      <DtField
        v-if="kind === 'string' || kind === 'char'"
        label="字符最大长度（1–200）"
        required
      >
        <DtNumberInput
          v-model="strLength"
          :range="{ min: 1, max: 200, step: 1 }"
          aria-label="S7 字符串长度"
          @update:model-value="onNumberChanged"
        />
      </DtField>
    </div>

    <DtField
      label="寻址串（可直接粘贴 DB10.DBD8 / DB10.DBX0.3 / VW100 自动识别）"
      required
      :error="
        address.trim() && checked.error && !classicCandidate
          ? checked.error
          : undefined
      "
    >
      <DtInput
        v-model="address"
        class="font-mono"
        placeholder="DB10:0:float32 或粘贴 DB10.DBD0"
      />
      <template v-if="classicCandidate" #actions>
        <DtButton variant="outline" size="sm" @click="applyClassicNotation">
          转为规范地址
        </DtButton>
      </template>
    </DtField>

    <DtNotice v-if="classicHint" intent="info" icon="alert-circle">
      {{ classicHint }}
    </DtNotice>

    <div
      v-if="checked.parsed"
      class="flex flex-wrap items-center gap-2 text-xs text-text-secondary"
    >
      <span>对照记法</span>
      <DtTag mono size="sm">{{ classicS7Label(checked.parsed) }}</DtTag>
      <span>{{ byteRangeText }}</span>
    </div>
  </div>
</template>
