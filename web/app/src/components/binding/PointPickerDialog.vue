<script setup lang="ts">
/** @fileoverview 采集点位选择弹窗，支持关键词与智能检索、数据源筛选及结果回填。 */
import {
  DtButton,
  DtEmpty,
  DtIcon,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtSpinner,
  DtSwitch,
} from '@dt/ui'
import { computed, onUnmounted, watch } from 'vue'

import { AI_ENABLED } from '@/config/app'
import PointPickerItem from './PointPickerItem.vue'

import type { CollectPoint, PointMatchOut } from '@dt/contracts'
import {
  POINT_PICKER_PAGE_SIZE,
  usePointPicker,
} from '@/composables/usePointPicker'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    fieldKey: string | null
    /** 展示给用户的字段名称；未提供时回退显示字段键。 */
    label?: string | undefined
    /** 弹窗叠放层级。 */
    layer?: 'modal' | 'confirm'
  }>(),
  { layer: 'modal', label: undefined },
)

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  pick: [point: CollectPoint]
}>()

const picker = usePointPicker(true)
const candidates = computed(
  () => picker.matches.value?.items ?? picker.items.value,
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) {
      picker.dispose()
      return
    }
    void picker.loadSources()
    void picker.search()
  },
)

onUnmounted(picker.dispose)

/**
 * 切换筛选数据源并重新检索点位。
 * @param value 目标数据源标识
 */
function onSource(value: string): void {
  picker.sourceId.value = value
  void picker.search()
}

/**
 * 解析所选点位并回传后关闭弹窗。
 * @param point 用户选中的点位记录
 */
async function choose(point: CollectPoint | PointMatchOut): Promise<void> {
  const selected = await picker.resolve(point)
  if (selected === null) return
  emit('pick', selected)
  emit('update:modelValue', false)
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    title="选择采集点位"
    :description="label ?? fieldKey ?? undefined"
    :layer="props.layer"
    width="40rem"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex max-h-96 flex-col gap-3">
      <div v-if="AI_ENABLED" class="flex flex-wrap items-center gap-2">
        <DtSwitch
          v-model="picker.semantic.value"
          size="sm"
          label="智能检索"
          @update:model-value="picker.search()"
        />
        <span class="text-xs text-text-secondary"
          >支持设备、位置和测量量描述，例如“余热回收水箱温度”</span
        >
      </div>
      <div class="flex flex-wrap gap-2">
        <DtSelect
          :model-value="picker.sourceId.value"
          :options="picker.sourceOptions.value"
          size="sm"
          aria-label="数据源"
          class="w-44 max-w-full"
          @update:model-value="onSource"
        />
        <DtInput
          v-model="picker.keyword.value"
          size="sm"
          class="min-w-48 flex-1"
          aria-label="搜索点位"
          :maxlength="picker.ranked.value ? 300 : undefined"
          :placeholder="
            picker.semantic.value
              ? '输入点位描述后按回车键搜索'
              : picker.ranked.value
                ? '按名称、编码或描述搜索'
                : '按名称或编码搜索'
          "
          @enter="picker.search()"
        >
          <template #leading><DtIcon name="search" :size="14" /></template>
        </DtInput>
        <DtButton
          size="sm"
          icon="search"
          :loading="picker.loading.value"
          @click="picker.search()"
          >搜索</DtButton
        >
      </div>

      <DtNotice
        v-if="picker.sourceError.value"
        intent="warning"
        icon="alert-circle"
      >
        数据源列表加载失败（{{ picker.sourceError.value }}），仍可搜索点位。
      </DtNotice>

      <DtNotice
        v-if="AI_ENABLED && picker.matches.value?.note"
        intent="warning"
        icon="alert-circle"
      >
        {{ picker.matches.value.note }}
      </DtNotice>
      <p
        v-if="AI_ENABLED && picker.matches.value"
        class="text-xs text-text-secondary"
      >
        {{
          picker.matches.value.mode === 'hybrid'
            ? '已结合语义与关键词检索'
            : '本次按关键词检索'
        }}，按相关性显示候选；请核对名称、编码与数据源。
      </p>
      <DtNotice v-if="picker.error.value" intent="danger" icon="alert-triangle">
        {{ picker.error.value }}
      </DtNotice>
      <DtSpinner v-if="picker.loading.value && candidates.length === 0" />
      <DtEmpty
        v-else-if="!picker.error.value && candidates.length === 0"
        icon="search"
        title="没有匹配的点位"
        hint="请按设备名称、位置、测量指标或点位编码搜索。"
      />
      <div
        v-else-if="candidates.length"
        class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto"
      >
        <PointPickerItem
          v-for="point in candidates"
          :key="point.id"
          :point="point"
          :source-name="picker.sourceName(point.source_id)"
          :disabled="picker.selecting.value"
          @pick="choose(point)"
        />
      </div>

      <div
        v-if="picker.matches.value"
        class="flex shrink-0 items-center justify-between gap-2"
      >
        <p class="text-xs text-text-secondary" role="status">
          已显示 {{ candidates.length }} 个相关点位{{
            picker.isSearchLimitReached.value
              ? '；已达显示上限，请用数据源或更具体的描述缩小范围。'
              : ''
          }}
        </p>
        <DtButton
          v-if="picker.canLoadMore.value"
          size="sm"
          class="shrink-0"
          variant="ghost"
          :loading="picker.loading.value"
          :disabled="picker.selecting.value"
          @click="picker.loadMore()"
          >显示更多</DtButton
        >
      </div>

      <p v-if="picker.hasMore.value" class="dt-pick__more">
        共 {{ picker.total.value }} 个点位，只列出前
        {{ POINT_PICKER_PAGE_SIZE }} 个；用数据源或关键字缩小范围。
      </p>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-pick__more {
  color: var(--text-secondary);
}
</style>
