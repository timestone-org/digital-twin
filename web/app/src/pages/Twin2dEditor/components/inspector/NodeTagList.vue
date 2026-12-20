<script setup lang="ts">
/**
 * @fileoverview 节点标签配置面板，支持添加、编辑和删除节点自定义键值对标签。
 */
import { TWIN_2D_MAX_TAG_LENGTH } from '@dt/twin2d'
import { DtButton, DtEmpty, DtInput } from '@dt/ui'
import { computed, ref } from 'vue'

const props = defineProps<{
  /** 节点当前标签集合。 */
  modelValue: Readonly<Record<string, string>>
}>()

const emit = defineEmits<{
  /** 产出更新后的标签集合与连续输入分段标识。 */
  update: [Readonly<Record<string, string>>, string | null]
  /** 通知结束当前连续输入分段。 */
  blur: []
}>()

/** 新增标签输入框草稿值。 */
const draftKey = ref('')
const draftValue = ref('')

const rows = computed(() =>
  Object.entries(props.modelValue).map(([key, value]) => ({ key, value })),
)

/** 待新增标签的规范化键名。 */
const nextKey = computed(() =>
  draftKey.value.trim().slice(0, TWIN_2D_MAX_TAG_LENGTH),
)
const canAdd = computed(
  () =>
    nextKey.value !== '' &&
    !rows.value.some((row) => row.key === nextKey.value),
)

/**
 * 更新指定标签的值。
 * @param key 标签键名
 * @param value 新的标签值
 */
function setValue(key: string, value: string): void {
  emit(
    'update',
    { ...props.modelValue, [key]: value.slice(0, TWIN_2D_MAX_TAG_LENGTH) },
    `tag:${key}`,
  )
}

/**
 * 删除指定标签。
 * @param key 标签键名
 */
function removeTag(key: string): void {
  const kept = new Map(
    rows.value
      .filter((row) => row.key !== key)
      .map((row) => [row.key, row.value] as const),
  )
  emit('update', Object.fromEntries(kept), null)
}

/** 添加草稿区的新标签并清空输入框。 */
function addTag(): void {
  if (!canAdd.value) return
  emit(
    'update',
    {
      ...props.modelValue,
      [nextKey.value]: draftValue.value.slice(0, TWIN_2D_MAX_TAG_LENGTH),
    },
    null,
  )
  draftKey.value = ''
  draftValue.value = ''
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <DtEmpty
      v-if="rows.length === 0"
      size="inline"
      class="flex-wrap"
      title="暂无标签"
      hint="标签使用自定义键值对，可用于区分仅外观不同的节点子类。"
      data-test="tag-empty"
    />

    <div
      v-for="row in rows"
      :key="row.key"
      class="flex items-end gap-1"
      :data-test="`tag-row-${row.key}`"
    >
      <span
        class="min-w-0 flex-1 truncate pb-1.5 text-xs text-text-secondary"
        :title="row.key"
      >
        {{ row.key }}
      </span>
      <DtInput
        class="min-w-0 flex-1"
        :model-value="row.value"
        size="sm"
        aria-label="标签值"
        :data-test="`tag-value-${row.key}`"
        @update:model-value="setValue(row.key, $event)"
      />
      <DtButton
        size="xs"
        variant="ghost"
        intent="danger"
        icon="trash"
        aria-label="删除标签"
        title="删除标签"
        :data-test="`tag-remove-${row.key}`"
        @click="removeTag(row.key)"
      />
    </div>

    <div class="flex items-end gap-1">
      <DtInput
        v-model="draftKey"
        class="min-w-0 flex-1"
        size="sm"
        label="新键"
        placeholder="subtype"
        data-test="tag-new-key"
      />
      <DtInput
        v-model="draftValue"
        class="min-w-0 flex-1"
        size="sm"
        label="新值"
        placeholder="solar"
        data-test="tag-new-value"
      />
      <DtButton
        size="sm"
        variant="outline"
        intent="neutral"
        icon="plus"
        :disabled="!canAdd"
        aria-label="添加标签"
        title="添加标签"
        data-test="tag-add"
        @click="addTag"
      />
    </div>
  </div>
</template>
