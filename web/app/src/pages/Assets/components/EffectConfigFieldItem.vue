<script setup lang="ts">
/** @fileoverview 单个插件配置字段渲染器，按字段类型渲染对应的输入、选择、空间或列表控件。 */
import type { EffectPluginConfigField } from '@dt/contracts'
import {
  DtButton,
  DtHelpTip,
  DtIconButton,
  DtInput,
  DtNumberInput,
  DtSelect,
  DtSwitch,
  DtTag,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import {
  buildDefaultListItem,
  isFieldVisible,
} from '../scripts/effectPluginHelpers'
import EffectSpatialField from './EffectSpatialField.vue'

defineOptions({ name: 'EffectConfigFieldItem' })

const props = defineProps<{
  field: EffectPluginConfigField
  modelValue: unknown
  rootConfig: Readonly<Record<string, unknown>>
  nodeNames: readonly string[]
  materialNames: readonly string[]
  variableOptions: readonly { value: string; label: string }[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: unknown]
}>()

const customNodeDraft = ref('')

const numberVal = computed(() =>
  typeof props.modelValue === 'number' && Number.isFinite(props.modelValue)
    ? props.modelValue
    : Number(props.field.default ?? 0),
)

const stringVal = computed(() => {
  if (typeof props.modelValue === 'string') return props.modelValue
  return typeof props.field.default === 'string' ? props.field.default : ''
})

const boolVal = computed(() => Boolean(props.modelValue))

const nodeList = computed<readonly string[]>(() =>
  Array.isArray(props.modelValue)
    ? props.modelValue.filter((x): x is string => typeof x === 'string')
    : [],
)

const listItems = computed<readonly Record<string, unknown>[]>(() =>
  Array.isArray(props.modelValue)
    ? props.modelValue.filter(
        (x): x is Record<string, unknown> =>
          typeof x === 'object' && x !== null && !Array.isArray(x),
      )
    : [],
)

let nextListRowId = 1
const listRowIds = ref<number[]>([])

watch(
  () => listItems.value.length,
  (length) => {
    while (listRowIds.value.length < length) {
      listRowIds.value.push(nextListRowId++)
    }
    if (listRowIds.value.length > length) {
      listRowIds.value.splice(length)
    }
  },
  { immediate: true, flush: 'sync' },
)

const listRows = computed(() =>
  listItems.value.map((item, position) => ({
    key: listRowIds.value[position] ?? 0,
    item,
  })),
)

const isSpatial = computed(
  () =>
    props.field.type === 'vec3' ||
    props.field.type === 'path3d' ||
    props.field.type === 'bbox3d',
)

const selectOptions = computed(() => {
  if (props.field.type === 'select') return [...(props.field.options ?? [])]
  if (props.field.type === 'varRef') {
    const base = [...props.variableOptions]
    if (stringVal.value && !base.some((o) => o.value === stringVal.value)) {
      base.unshift({ value: stringVal.value, label: stringVal.value })
    }
    return base
  }
  const source =
    props.field.type === 'nodeName' ? props.nodeNames : props.materialNames
  const opts = source.map((name) => ({ value: name, label: name }))
  if (stringVal.value && !source.includes(stringVal.value)) {
    opts.unshift({ value: stringVal.value, label: stringVal.value })
  }
  return [{ value: '', label: '未选择' }, ...opts]
})

/**
 * 切换指定节点在列表中的选中状态。
 * @param name 节点名称
 */
function toggleNode(name: string): void {
  const exists = nodeList.value.includes(name)
  const next = exists
    ? nodeList.value.filter((item) => item !== name)
    : [...nodeList.value, name]
  emit('update:modelValue', next)
}

/** 将输入的自定义节点名添加到已选列表。 */
function addCustomNode(): void {
  const name = customNodeDraft.value.trim()
  if (name === '' || nodeList.value.includes(name)) return
  emit('update:modelValue', [...nodeList.value, name])
  customNodeDraft.value = ''
}

/** 向嵌套列表字段新增一条默认条目。 */
function addListItem(): void {
  listRowIds.value.push(nextListRowId++)
  emit('update:modelValue', [
    ...listItems.value,
    buildDefaultListItem(props.field.itemFields ?? []),
  ])
}

/**
 * 删除嵌套列表字段中指定位置的条目。
 * @param idx 条目索引
 */
function removeListItem(idx: number): void {
  listRowIds.value.splice(idx, 1)
  emit(
    'update:modelValue',
    listItems.value.filter((_item, i) => i !== idx),
  )
}

/**
 * 更新嵌套列表字段中指定条目的子字段值。
 * @param idx 条目索引
 * @param subKey 子字段键名
 * @param val 新的子字段值
 */
function updateListItemField(idx: number, subKey: string, val: unknown): void {
  emit(
    'update:modelValue',
    listItems.value.map((item, i) =>
      i === idx ? { ...item, [subKey]: val } : item,
    ),
  )
}

/**
 * 同步取色器选择的色值。
 * @param event 颜色输入事件
 */
function onColorPick(event: Event): void {
  if (event.target instanceof HTMLInputElement) {
    emit('update:modelValue', event.target.value)
  }
}

const fieldLabel = computed(() =>
  props.field.unit
    ? `${props.field.label}（${props.field.unit}）`
    : props.field.label,
)
</script>

<template>
  <div class="dt-cfg-field">
    <div v-if="field.type === 'boolean'" class="flex items-center gap-1.5">
      <DtSwitch
        :model-value="boolVal"
        :label="fieldLabel"
        size="sm"
        @update:model-value="emit('update:modelValue', $event)"
      />
      <DtHelpTip v-if="field.help" :label="field.label" :text="field.help" />
    </div>

    <DtNumberInput
      v-else-if="field.type === 'number'"
      :model-value="numberVal"
      :label="field.label"
      :unit="field.unit || undefined"
      :hint="field.help || undefined"
      :steppers="false"
      size="sm"
      :range="{
        min: field.min ?? -10000,
        max: field.max ?? 10000,
        step: field.step ?? 0.1,
      }"
      @update:model-value="emit('update:modelValue', $event ?? 0)"
    />

    <DtSelect
      v-else-if="
        field.type === 'select' ||
        field.type === 'varRef' ||
        ((field.type === 'nodeName' || field.type === 'materialName') &&
          selectOptions.length > 1)
      "
      :model-value="stringVal"
      :label="fieldLabel"
      :hint="field.help || undefined"
      :options="selectOptions"
      size="sm"
      @update:model-value="emit('update:modelValue', $event)"
    />

    <fieldset v-else-if="field.type === 'color'" class="dt-cfg-field__group">
      <legend class="dt-cfg-field__legend">
        <span class="dt-cfg-field__label">{{ fieldLabel }}</span>
        <DtHelpTip v-if="field.help" :label="field.label" :text="field.help" />
      </legend>
      <div class="flex items-center gap-2">
        <input
          class="dt-cfg-field__color"
          type="color"
          :value="stringVal.startsWith('#') ? stringVal : '#00e5ff'"
          :aria-label="field.label"
          @input="onColorPick"
        />
        <DtInput
          class="min-w-0 flex-1"
          :model-value="stringVal"
          size="sm"
          :aria-label="`${field.label}色值`"
          @update:model-value="emit('update:modelValue', $event)"
        />
      </div>
    </fieldset>

    <EffectSpatialField
      v-else-if="isSpatial"
      :field="field"
      :label="fieldLabel"
      :model-value="modelValue"
      @update:model-value="emit('update:modelValue', $event)"
    />

    <div
      v-else-if="field.type === 'nodeNameList'"
      class="flex flex-col gap-1.5"
    >
      <div class="flex items-center gap-1.5">
        <span class="dt-cfg-field__label">{{ fieldLabel }}</span>
        <DtHelpTip v-if="field.help" :label="field.label" :text="field.help" />
      </div>
      <div v-if="nodeNames.length > 0" class="flex flex-wrap gap-1">
        <DtButton
          v-for="name in nodeNames.slice(0, 24)"
          :key="name"
          size="sm"
          variant="outline"
          :pressed="nodeList.includes(name)"
          @click="toggleNode(name)"
        >
          {{ name }}
        </DtButton>
        <span
          v-if="nodeNames.length > 24"
          class="self-center text-xs text-text-disabled"
        >
          +{{ nodeNames.length - 24 }} 个节点可手动输入添加
        </span>
      </div>
      <div v-if="nodeList.length > 0" class="flex flex-wrap gap-1">
        <span
          v-for="picked in nodeList"
          :key="picked"
          class="inline-flex items-center gap-0.5"
        >
          <DtTag size="sm" mono>{{ picked }}</DtTag>
          <DtIconButton
            icon="close"
            :label="`移除节点 ${picked}`"
            variant="ghost"
            intent="neutral"
            size="sm"
            @click="toggleNode(picked)"
          />
        </span>
      </div>
      <div class="flex items-center gap-1.5">
        <DtInput
          v-model="customNodeDraft"
          class="min-w-0 flex-1"
          size="sm"
          placeholder="输入模型节点名后回车添加"
          aria-label="新增节点名"
          @enter="addCustomNode"
        />
        <DtButton size="sm" variant="soft" @click="addCustomNode"
          >添加</DtButton
        >
      </div>
    </div>

    <div v-else-if="field.type === 'list'" class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <span class="flex items-center gap-1.5">
          <span class="dt-cfg-field__label">
            {{ fieldLabel }}（{{ listItems.length }} 项）
          </span>
          <DtHelpTip
            v-if="field.help"
            :label="field.label"
            :text="field.help"
          />
        </span>
        <DtButton size="sm" variant="soft" icon="plus" @click="addListItem">
          新增项
        </DtButton>
      </div>
      <div
        v-for="(row, idx) in listRows"
        :key="`item-${field.key}-${row.key}`"
        class="dt-cfg-field__card"
      >
        <div class="flex items-center justify-between">
          <DtTag size="sm">#{{ idx + 1 }}</DtTag>
          <DtIconButton
            icon="trash"
            label="删除条目"
            variant="ghost"
            intent="danger"
            size="sm"
            @click="removeListItem(idx)"
          />
        </div>
        <template v-for="sub in field.itemFields ?? []" :key="sub.key">
          <EffectConfigFieldItem
            v-if="isFieldVisible(sub, row.item, rootConfig)"
            :field="sub"
            :model-value="row.item[sub.key]"
            :root-config="rootConfig"
            :node-names="nodeNames"
            :material-names="materialNames"
            :variable-options="variableOptions"
            @update:model-value="updateListItemField(idx, sub.key, $event)"
          />
        </template>
      </div>
    </div>

    <DtInput
      v-else
      :model-value="stringVal"
      :label="fieldLabel"
      :hint="field.help || undefined"
      :placeholder="field.placeholder || undefined"
      size="sm"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </div>
</template>

<style scoped lang="scss">
.dt-cfg-field {
  display: flex;
  flex-direction: column;
  gap: 4px;

  &__group {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }

  &__legend {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0;
  }

  &__label {
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
    font-weight: 500;
  }

  &__color {
    width: 32px;
    height: 30px;
    padding: 2px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    background: var(--surface-base);
    cursor: pointer;
  }

  &__card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
  }
}
</style>
