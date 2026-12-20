<script setup lang="ts">
/** @fileoverview 西门子 S7 PLC 型号预设、握手方式与通信负载预算配置字段。 */
import { computed } from 'vue'
import { DtField, DtInput, DtNotice, DtNumberInput, DtSelect } from '@dt/ui'
import {
  S7_CONNECTION_MODE_OPTIONS,
  S7_CONNECTION_TYPE_OPTIONS,
  S7_PLC_MODEL_OPTIONS,
  S7_PLC_MODELS,
  defaultS7Options,
  s7ModelPreset,
  type S7PlcModel,
} from '../scripts/s7Options'

const options = defineModel<Record<string, string>>({ required: true })

/**
 * 创建去除首尾空白的字符串配置项双向绑定。
 * @param key 配置键名
 * @param fallback 默认值
 */
function textField(key: string, fallback: string) {
  return computed<string>({
    get: () => options.value[key] ?? fallback,
    set: (value) => {
      options.value = { ...options.value, [key]: value.trim() }
    },
  })
}

/**
 * 创建整数配置项双向绑定。
 * @param key 配置键名
 * @param fallback 默认值
 */
function intField(key: string, fallback: number) {
  return computed<number | undefined>({
    get: () => {
      const raw = options.value[key]
      if (raw === undefined || raw === '') return fallback
      const parsed = Number(raw)
      return Number.isFinite(parsed) ? parsed : fallback
    },
    set: (value) => {
      const next = { ...options.value }
      if (value === undefined) delete next[key]
      else next[key] = String(Math.round(value))
      options.value = next
    },
  })
}

const plcModel = computed<string>({
  get: () => options.value['plc_model'] ?? 's7_1200',
  set: (value) => {
    const resolved: S7PlcModel =
      S7_PLC_MODELS.find((one) => one === value) ?? 's7_1200'
    const preset = defaultS7Options(resolved)
    options.value = {
      ...preset,
      max_gap_bytes:
        options.value['max_gap_bytes'] ?? preset['max_gap_bytes'] ?? '0',
      max_requests_per_cycle:
        options.value['max_requests_per_cycle'] ??
        preset['max_requests_per_cycle'] ??
        '4',
    }
  },
})

const connectionMode = textField('connection_mode', 'rack_slot')
const connectionType = textField('connection_type', 'op')
const rack = intField('rack', 0)
const slot = intField('slot', 1)
const localTsap = textField('local_tsap', '0100')
const remoteTsap = textField('remote_tsap', '0200')
const maxPduBytes = intField('max_pdu_bytes', 240)
const maxGapBytes = intField('max_gap_bytes', 0)
const maxRequestsPerCycle = intField('max_requests_per_cycle', 4)

const presetInfo = computed(() => s7ModelPreset(plcModel.value))
const isTsap = computed(() => connectionMode.value === 'tsap')
</script>

<template>
  <div class="flex flex-col gap-3">
    <p class="m-0 text-xs text-text-secondary">
      保存配置后，采集进程需启用 PLC 只读采集并在允许清单中放行目标
      IP:端口，才能建立 S7 连接。本期驱动仅支持只读采集。
    </p>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <DtSelect
        v-model="plcModel"
        label="PLC 型号预设"
        :options="S7_PLC_MODEL_OPTIONS"
        hint="切换型号将自动填充推荐的机架/槽号或 TSAP 参数。"
        aria-label="PLC 型号预设"
      />
      <DtSelect
        v-model="connectionMode"
        label="握手方式"
        :options="S7_CONNECTION_MODE_OPTIONS"
        aria-label="S7 握手方式"
      />
    </div>

    <DtNotice v-if="presetInfo.hint" intent="info" icon="alert-circle">
      {{ presetInfo.hint }}
    </DtNotice>

    <div v-if="!isTsap" class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <DtField label="机架号（Rack）" hint="通常为 0（范围 0–7）。">
        <DtNumberInput
          v-model="rack"
          :range="{ min: 0, max: 7, step: 1 }"
          aria-label="S7 机架号"
        />
      </DtField>
      <DtField
        label="槽号（Slot）"
        hint="1200/1500 默认 1，300 默认 2，400 默认 3。"
      >
        <DtNumberInput
          v-model="slot"
          :range="{ min: 0, max: 31, step: 1 }"
          aria-label="S7 槽号"
        />
      </DtField>
      <DtSelect
        v-model="connectionType"
        label="连接资源类型"
        :options="S7_CONNECTION_TYPE_OPTIONS"
        aria-label="S7 连接资源类型"
      />
    </div>

    <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <DtField label="本地 TSAP（十六进制）" hint="4 位十六进制，如 0100。">
        <DtInput
          v-model="localTsap"
          class="font-mono"
          placeholder="0100"
          aria-label="本地 TSAP"
        />
      </DtField>
      <DtField
        label="远端 TSAP（十六进制）"
        hint="S7-200 Smart 常用 0200 或 0201。"
      >
        <DtInput
          v-model="remoteTsap"
          class="font-mono"
          placeholder="0200"
          aria-label="远端 TSAP"
        />
      </DtField>
    </div>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <DtField label="PDU 预算（字节）" hint="240–960，取与 PLC 协商值较小者。">
        <DtNumberInput
          v-model="maxPduBytes"
          :range="{ min: 240, max: 960, step: 16 }"
          aria-label="PDU 预算"
        />
      </DtField>
      <DtField
        label="合包空洞上限（字节）"
        hint="默认 0（不跨未配置间隙读取），最大 16。"
      >
        <DtNumberInput
          v-model="maxGapBytes"
          :range="{ min: 0, max: 16, step: 1 }"
          aria-label="合包空洞上限"
        />
      </DtField>
      <DtField
        label="单轮最大请求包"
        hint="1–16，防止过多分散 DB 冲击扫描周期。"
      >
        <DtNumberInput
          v-model="maxRequestsPerCycle"
          :range="{ min: 1, max: 16, step: 1 }"
          aria-label="单轮最大请求包"
        />
      </DtField>
    </div>
  </div>
</template>
