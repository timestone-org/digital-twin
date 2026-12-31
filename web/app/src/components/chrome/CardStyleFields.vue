<script setup lang="ts">
/** @fileoverview 卡片外观配置字段组，提供预设风格选择与分组外观设置。 */
import type { CardChrome, DtSelectOption } from '@dt/contracts'
import { DtIcon, DtSelect } from '@dt/ui'
import { computed, ref } from 'vue'

import CardStyleField from './CardStyleField.vue'
import {
  CARD_COMMON_FIELDS,
  CARD_FIELD_GROUPS,
  DEFAULT_OPEN_GROUP,
  cardGroupDisabledReason,
  chromeEntries,
  visibleCardFields,
  type CardFieldContext,
} from '@/features/dashboard/cardStyleFields'
import {
  CARD_STYLE_VARIANTS,
  CUSTOM_STYLE_ID,
  matchCardStyle,
} from '@/features/dashboard/cardStyleVariants'

const props = defineProps<{
  modelValue: CardChrome
  /** 当前卡片的字段适配上下文；未传入时展示全部字段。 */
  context?: CardFieldContext | undefined
}>()

const emit = defineEmits<{ 'update:modelValue': [value: CardChrome] }>()

/**
 * 合并外观变更并移除空值字段后回传完整配置。
 * @param patch 本次变更的字段集合
 */
function applyPatch(patch: CardChrome): void {
  const next: CardChrome = { ...props.modelValue }
  for (const [key, value] of chromeEntries(patch)) {
    if (value === undefined || value === null || value === '') {
      delete next[key]
    } else {
      next[key] = value
    }
  }
  emit('update:modelValue', next)
}

const styleId = computed(() => {
  const style = matchCardStyle(props.modelValue)
  if (!props.context || style !== 'default') return style
  return chromeEntries(props.modelValue).length === 0
    ? 'inherit'
    : CUSTOM_STYLE_ID
})

const displayed = computed(() => ({
  ...props.context?.effective,
  ...props.modelValue,
}))

const styleOptions = computed<DtSelectOption[]>(() => {
  const variants = props.context
    ? CARD_STYLE_VARIANTS.filter((item) => item.id !== 'default')
    : CARD_STYLE_VARIANTS
  const options: DtSelectOption[] = variants.map((variant) => ({
    value: variant.id,
    label: variant.label,
  }))
  if (props.context) options.unshift({ value: 'inherit', label: '跟随大屏' })
  if (styleId.value === CUSTOM_STYLE_ID) {
    options.push({ value: CUSTOM_STYLE_ID, label: '自定义', disabled: true })
  }
  return options
})

const styleHint = computed(() =>
  styleId.value === 'inherit'
    ? '使用页面的卡片外观缺省，可在下方单独覆盖。'
    : (CARD_STYLE_VARIANTS.find((variant) => variant.id === styleId.value)
        ?.hint ?? '已在风格基础上改过单项'),
)

/**
 * 应用指定的外观预设或恢复继承上级外观。
 * @param id 目标外观风格标识
 */
function applyStyle(id: string): void {
  if (id === 'inherit' && props.context) {
    emit('update:modelValue', {})
    return
  }
  const variant = CARD_STYLE_VARIANTS.find((item) => item.id === id)
  if (variant) applyPatch(variant.patch())
}

const openGroups = ref(new Set<string>([DEFAULT_OPEN_GROUP]))

/**
 * 切换指定外观配置分组的展开状态。
 * @param id 目标分组标识
 */
function toggleGroup(id: string): void {
  if (openGroups.value.has(id)) openGroups.value.delete(id)
  else openGroups.value.add(id)
}

const commonFields = computed(() =>
  visibleCardFields(CARD_COMMON_FIELDS, props.context),
)

const groups = computed(() =>
  CARD_FIELD_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    fields: visibleCardFields(
      group.fields,
      props.context,
      displayed.value.borderStyle,
    ),
    reason:
      props.context === undefined
        ? null
        : cardGroupDisabledReason(group.id, props.context),
  })).filter((group) => group.fields.length > 0),
)
</script>

<template>
  <div class="flex flex-col gap-3">
    <DtSelect
      :model-value="styleId"
      :options="styleOptions"
      :help="styleHint"
      label="外观风格"
      size="sm"
      @update:model-value="applyStyle"
    />

    <section class="dt-config-grid" aria-label="卡片表面与显示">
      <CardStyleField
        v-for="field in commonFields"
        :key="field.key"
        :field="field"
        :value="displayed[field.key]"
        @update="applyPatch({ [field.key]: $event })"
      />
    </section>

    <section
      v-for="group in groups"
      :key="group.id"
      class="flex flex-col gap-2 border-t border-border-subtle pt-3"
    >
      <button
        type="button"
        class="card-style__group"
        :aria-expanded="openGroups.has(group.id)"
        @click="toggleGroup(group.id)"
      >
        <DtIcon
          :name="openGroups.has(group.id) ? 'chevron-down' : 'chevron-right'"
          :size="12"
        />
        {{ group.label }}
      </button>

      <template v-if="openGroups.has(group.id)">
        <p
          v-if="group.reason !== null"
          class="m-0 text-2xs text-text-disabled"
          :data-test="`card-group-off-${group.id}`"
        >
          {{ group.reason }}
        </p>
        <div class="dt-config-grid">
          <CardStyleField
            v-for="field in group.fields"
            :key="field.key"
            :field="field"
            :value="displayed[field.key]"
            :disabled="group.reason !== null"
            @update="applyPatch({ [field.key]: $event })"
          />
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped lang="scss">
.card-style__group {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  font-size: var(--font-size-caption);
  color: var(--text-secondary);
  cursor: pointer;
  transition: color 0.15s ease;
}

.card-style__group:hover {
  color: var(--text-primary);
}
</style>
