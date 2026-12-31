<script setup lang="ts">
/**
 * @fileoverview 信息牌与部件详情共用的字段列表编辑组件，支持字段增删改、排序、常用测点添加及行号与重名提示。
 */
import {
  type TwinPanel,
  type TwinPanelField,
  flattenPanelFields,
  panelKindUsesState,
} from '@dt/twin-config'
import {
  DtDropdownMenu,
  DtButton,
  DtEmpty,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtSwitch,
} from '@dt/ui'
import type { DtMenuItem } from '@dt/contracts'
import { computed } from 'vue'

import { useRowKeys } from '@/features/dashboard/rowKeys'
import { PANEL_FIELD_PRESETS } from '../../scripts/panelFieldPresets'
import PanelFieldGraph from './PanelFieldGraph.vue'

const props = withDefaults(
  defineProps<{
    panel: TwinPanel
    /** 当前容器之前已有的字段行数，省略时按本容器内序号显示。 */
    rowOffset?: number | undefined
    /** 字段所属容器的名称，用于行号与空态提示文案。 */
    owner?: string
  }>(),
  { rowOffset: undefined, owner: '信息牌' },
)

const emit = defineEmits<{ 'update:fields': [TwinPanelField[]] }>()

const DECIMALS_RANGE = { min: 0, max: 10, step: 1 } // 小数位输入范围

const rowKeys = useRowKeys(() => props.panel.fields.length)

/** 一行字段连同它的行号与取值键。 */
const rows = computed(() =>
  flattenPanelFields([props.panel]).map((entry, index) => ({
    key: rowKeys.keys.value[index],
    field: entry.field,
    valueKey: entry.valueKey,
    index,
    row: (props.rowOffset ?? 0) + index + 1,
    usesState: panelKindUsesState(entry.field.kind),
  })),
)

const hasFormattedFields = computed(() =>
  rows.value.some((row) => !row.usesState),
)

const rowLabel = computed(() =>
  props.rowOffset === undefined ? `本${props.owner}第` : '第',
)

/** 列表内存在重复的字段键集合。 */
const duplicateKeys = computed(() => {
  const seen = new Set<string>()
  const clashed = new Set<string>()
  for (const field of props.panel.fields) {
    if (seen.has(field.key)) clashed.add(field.key)
    seen.add(field.key)
  }
  return [...clashed]
})

/**
 * 发出更新后的字段列表。
 * @param next 新的字段列表
 */
function write(next: TwinPanelField[]): void {
  emit('update:fields', next)
}

/**
 * 更新指定下标字段的局部属性。
 * @param index 目标字段下标
 * @param next 需要合并的字段属性
 */
function patch(index: number, next: Partial<TwinPanelField>): void {
  write(
    props.panel.fields.map((field, at) =>
      at === index ? { ...field, ...next } : field,
    ),
  )
}

/** 生成当前列表内唯一的字段键。 */
function freshKey(): string {
  const taken = new Set(props.panel.fields.map((field) => field.key))
  let serial = props.panel.fields.length + 1
  while (taken.has(`f${serial}`)) serial += 1
  return `f${serial}`
}

/** 常用测点菜单：点一项就按它的展示口径加一个字段。 */
const presetItems = computed<DtMenuItem[]>(() =>
  PANEL_FIELD_PRESETS.map((preset) => ({
    value: preset.id,
    label:
      preset.unit === '' ? preset.label : `${preset.label}（${preset.unit}）`,
  })),
)

/**
 * 按选中的常用测点预设追加一个字段。
 * @param item 选中的预设菜单项
 */
function addPreset(item: DtMenuItem): void {
  const preset = PANEL_FIELD_PRESETS.find((entry) => entry.id === item.value)
  if (preset === undefined) return
  write([
    ...props.panel.fields,
    {
      key: freshKey(),
      label: preset.label,
      unit: preset.unit,
      prefix: '',
      decimals: preset.decimals,
      staticText: '',
      kind: preset.kind,
      min: preset.min,
      max: preset.max,
      levels: [],
      ...(preset.state === undefined ? {} : { state: { ...preset.state } }),
    },
  ])
}

/** 追加一个默认文本字段。 */
function add(): void {
  write([
    ...props.panel.fields,
    {
      key: freshKey(),
      label: `字段 ${props.panel.fields.length + 1}`,
      unit: '',
      prefix: '',
      decimals: 2,
      staticText: '',
      kind: 'text',
      min: 0,
      max: 100,
      levels: [],
    },
  ])
}

/**
 * 删除指定下标的字段。
 * @param index 待删除字段的下标
 */
function removeAt(index: number): void {
  rowKeys.removeAt(index)
  write(props.panel.fields.filter((_, at) => at !== index))
}

/**
 * 上下移动指定下标的字段。
 * @param index 当前下标
 * @param delta 移动偏移量（-1 上移，1 下移）
 */
function move(index: number, delta: number): void {
  const to = index + delta
  const next = [...props.panel.fields]
  const moved = next[index]
  if (to < 0 || to >= next.length || moved === undefined) return
  next.splice(index, 1)
  next.splice(to, 0, moved)
  rowKeys.swapAt(index, to)
  write(next)
}

/**
 * 切换字段是否固定小数位数。
 * @param index 目标字段下标
 * @param on 是否启用固定小数位数
 */
function toggleDecimals(index: number, on: boolean): void {
  patch(index, { decimals: on ? 0 : null })
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <p class="text-xs text-text-disabled">
      字段序号对应数据绑定中的行号；新增、删除或调整字段顺序会更新后续序号。
    </p>

    <DtNotice
      v-if="duplicateKeys.length > 0"
      intent="warning"
      icon="alert-triangle"
    >
      字段键重复（{{
        duplicateKeys.join('、')
      }}）：重复字段将显示同一实时值，请使用唯一的字段键。
    </DtNotice>

    <div
      v-for="row in rows"
      :key="row.key"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          {{ rowLabel }} {{ row.row }} 行 · {{ row.valueKey }}
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-up"
          :disabled="row.index === 0"
          aria-label="上移字段"
          title="上移字段"
          @click="move(row.index, -1)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-down"
          :disabled="row.index === rows.length - 1"
          aria-label="下移字段"
          title="下移字段"
          @click="move(row.index, 1)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除字段"
          title="删除字段"
          @click="removeAt(row.index)"
        />
      </div>

      <div
        class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-2"
      >
        <DtInput
          :model-value="row.field.key"
          label="字段键"
          help="更改字段键后需重新绑定数据。要修改牌面文字，请编辑标签。"
          aria-label="字段键"
          placeholder="字段键"
          size="sm"
          @update:model-value="patch(row.index, { key: $event })"
        />
        <DtInput
          :model-value="row.field.label"
          label="标签"
          aria-label="标签"
          placeholder="标签"
          size="sm"
          @update:model-value="patch(row.index, { label: $event })"
        />
        <template v-if="!row.usesState">
          <DtInput
            :model-value="row.field.prefix"
            label="数值前缀"
            aria-label="数值前缀"
            placeholder="前缀"
            size="sm"
            @update:model-value="patch(row.index, { prefix: $event })"
          />
          <DtInput
            :model-value="row.field.unit"
            label="单位"
            aria-label="单位"
            placeholder="单位"
            size="sm"
            @update:model-value="patch(row.index, { unit: $event })"
          />
        </template>
      </div>

      <div v-if="!row.usesState" class="flex items-center gap-1.5">
        <DtSwitch
          :model-value="row.field.decimals !== null"
          aria-label="指定小数位"
          size="sm"
          @update:model-value="toggleDecimals(row.index, $event)"
        />
        <span class="shrink-0 text-xs text-text-secondary">小数位</span>
        <DtNumberInput
          v-if="row.field.decimals !== null"
          class="min-w-0 flex-1"
          :model-value="row.field.decimals"
          :range="DECIMALS_RANGE"
          aria-label="小数位"
          size="sm"
          :steppers="false"
          @update:model-value="patch(row.index, { decimals: $event ?? 0 })"
        />
        <span v-else class="min-w-0 flex-1 text-xs text-text-disabled">
          保留原始小数位
        </span>
      </div>

      <DtInput
        v-if="!row.usesState"
        :model-value="row.field.staticText"
        label="静态文本"
        aria-label="静态文本"
        placeholder="静态文本（没有实时值时显示）"
        size="sm"
        @update:model-value="patch(row.index, { staticText: $event })"
      />

      <PanelFieldGraph :field="row.field" @update="patch(row.index, $event)" />
    </div>

    <DtEmpty
      v-if="rows.length === 0"
      size="inline"
      :title="`尚未配置${owner}字段`"
    />
    <p v-else-if="hasFormattedFields" class="text-xs text-text-disabled">
      静态文本仅用于显示，不参与计算；如需将固定值用于计算，请使用常量绑定。
    </p>

    <div class="flex items-center gap-2">
      <DtButton variant="soft" size="sm" icon="plus" block @click="add">
        添加字段
      </DtButton>
      <DtDropdownMenu
        size="sm"
        label="常用测点"
        :items="presetItems"
        data-test="panel-field-presets"
        @select="addPreset"
      />
    </div>
  </div>
</template>
