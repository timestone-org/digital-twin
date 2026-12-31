<script setup lang="ts">
/** @fileoverview 数字/条件文本的表达式输入：支持检索指标与点选常用句式，免手敲花括号。 */
import { computed, ref } from 'vue'
import { DtButton, DtInput } from '@dt/ui'
import type { ReportMetric } from '@dt/contracts'

const props = defineProps<{
  modelValue: string
  metrics: ReportMetric[]
  conditional: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const filter = ref('')
const names = computed(() => props.metrics.map((metric) => metric.name))
const filteredNames = computed(() => {
  const needle = filter.value.trim().toLowerCase()
  if (!needle) return names.value
  return names.value.filter((name) => name.toLowerCase().includes(needle))
})

const templates = computed(() => {
  const [first, second] = names.value
  if (!first) return []
  const other = second ?? first
  return props.conditional
    ? [
        {
          label: '升高 / 降低',
          value: `IF({${first}}>{${other}}, '升高', '降低')`,
        },
        {
          label: '达标 / 未达标',
          value: `IF({${first}}>=0, '达标', '未达标')`,
        },
      ]
    : [
        { label: '直接显示', value: `{${first}}` },
        {
          label: '变化率 %',
          value: `({${first}}-{${other}})/{${other}}*100`,
        },
      ]
})

/** 将指标占位符或片段追加到当前表达式。 @param text 待追加文本 */
function append(text: string): void {
  const current = props.modelValue
  emit(
    'update:modelValue',
    current && !current.endsWith(' ') ? `${current} ${text}` : current + text,
  )
}
</script>

<template>
  <div class="dt-form-grid__wide flex flex-col gap-2">
    <DtInput
      :model-value="props.modelValue"
      label="表达式"
      size="sm"
      :hint="
        props.conditional
          ? '引号内填写显示文本，不支持花括号。'
          : '指标写作 {指标名}，可加减乘除'
      "
      placeholder="IF({本期}>{上期}, '升高', '降低')"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <div v-if="names.length" class="flex flex-col gap-2">
      <DtInput
        v-if="names.length > 8"
        v-model="filter"
        size="sm"
        aria-label="筛选指标"
        placeholder="输入关键字筛选下方指标"
      />
      <div
        class="flex max-h-36 flex-wrap items-center gap-1 overflow-auto rounded border border-border-subtle p-2"
        role="group"
        aria-label="点选插入指标"
      >
        <span class="text-xs text-text-secondary">插入指标：</span>
        <DtButton
          v-for="name in filteredNames"
          :key="name"
          size="xs"
          variant="outline"
          @click="append(`{${name}}`)"
        >
          {{ name }}
        </DtButton>
        <span v-if="!filteredNames.length" class="text-xs text-text-secondary">
          无匹配指标
        </span>
      </div>
    </div>
    <p v-else class="text-sm text-text-secondary">
      暂无指标，请先在右侧「指标与计算」中添加指标。
    </p>
    <div
      v-if="templates.length"
      class="flex flex-wrap items-center gap-1"
      role="group"
      aria-label="常用写法"
    >
      <span class="text-xs text-text-secondary">常用写法：</span>
      <DtButton
        v-for="item in templates"
        :key="item.label"
        size="xs"
        variant="ghost"
        @click="emit('update:modelValue', item.value)"
      >
        {{ item.label }}
      </DtButton>
    </div>
  </div>
</template>
