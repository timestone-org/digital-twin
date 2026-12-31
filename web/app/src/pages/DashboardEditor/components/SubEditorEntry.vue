<script setup lang="ts">
/**
 * @fileoverview 整页子编辑器的入口按钮与泛型摘要卡片，依据模块声明渲染入口状态与摘要引用名称。
 */
import {
  parseAssetRef,
  type ModuleSubEditor,
  type ModuleSubEditorSummaryItem,
} from '@dt/contracts'
import { DtButton, DtHelpTip, DtTag } from '@dt/ui'
import { computed, onUnmounted, ref, watch } from 'vue'

import { getAsset, listModelEffects } from '@/api/assets'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useOpenSubEditor } from '@/features/dashboard/editorContext'

const props = withDefaults(
  defineProps<{
    subEditor: ModuleSubEditor
    /** 子编辑器接管的配置段当前值，用于判断是否已配置。 */
    value: unknown
    summary?: readonly ModuleSubEditorSummaryItem[] | undefined
  }>(),
  { summary: () => [] },
)

const open = useOpenSubEditor()

/** 是否已存在非空配置对象。 */
const configured = computed(
  () =>
    typeof props.value === 'object' &&
    props.value !== null &&
    Object.keys(props.value).length > 0,
)

const summaryItems = computed(() => props.summary ?? [])
const resolvedNames = ref<Record<string, string>>({})
const summaryFetch = useRacedFetch()

/**
 * 解析摘要项中的资源与模型效果引用名称。
 * @param items 待解析引用的摘要项列表
 */
async function resolveSummaryRefs(
  items: readonly ModuleSubEditorSummaryItem[],
): Promise<void> {
  summaryFetch.cancel()
  const targets = items.filter(
    (item) => item.assetRef !== undefined || item.modelEffectRef !== undefined,
  )
  if (targets.length === 0) return
  await summaryFetch.run(
    async (signal) => {
      const updates: Record<string, string> = {}
      await Promise.allSettled(
        targets.map(async (item) => {
          if (item.assetRef !== undefined) {
            const assetId = parseAssetRef(item.assetRef)
            if (assetId === null) return
            const asset = await getAsset(assetId, signal)
            updates[`asset:${item.assetRef}`] = asset.name
          }
          if (item.modelEffectRef !== undefined) {
            const assetId = parseAssetRef(item.modelEffectRef.assetRef)
            if (assetId === null) return
            const effects = await listModelEffects(assetId, signal)
            const found = effects.find(
              (eff) => eff.id === item.modelEffectRef?.effectId,
            )
            if (found !== undefined) {
              updates[`effect:${item.modelEffectRef.effectId}`] = found.name
            }
          }
        }),
      )
      return updates
    },
    {
      ok: (updates) => {
        if (Object.keys(updates).length > 0) {
          resolvedNames.value = { ...resolvedNames.value, ...updates }
        }
      },
      fail: () => undefined,
      settled: () => undefined,
    },
  )
}

watch(
  () =>
    summaryItems.value
      .map(
        (item) =>
          `${item.assetRef ?? ''}|${item.modelEffectRef?.assetRef ?? ''}:${item.modelEffectRef?.effectId ?? ''}`,
      )
      .join(';'),
  () => void resolveSummaryRefs(summaryItems.value),
  { immediate: true },
)

onUnmounted(() => summaryFetch.cancel())

/**
 * 返回摘要项最终用于展示的名称或原始值。
 * @param item 待显示的摘要项
 */
function displayValue(item: ModuleSubEditorSummaryItem): string {
  if (item.assetRef !== undefined) {
    return resolvedNames.value[`asset:${item.assetRef}`] ?? item.value
  }
  if (item.modelEffectRef !== undefined) {
    return (
      resolvedNames.value[`effect:${item.modelEffectRef.effectId}`] ??
      item.value
    )
  }
  return item.value
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <DtButton
        v-if="open !== null"
        variant="outline"
        size="sm"
        @click="open(subEditor)"
      >
        {{ subEditor.label }}
      </DtButton>
      <span
        class="text-xs"
        :class="configured ? 'text-text-secondary' : 'text-text-disabled'"
      >
        {{ configured ? '已配置' : '尚未配置' }}
      </span>
      <DtHelpTip
        v-if="subEditor.hint !== undefined"
        :text="subEditor.hint"
        :label="`${subEditor.label}说明`"
      />
    </div>
    <dl
      v-if="summaryItems.length > 0"
      class="dt-sub-summary"
      data-test="sub-editor-summary"
    >
      <template v-for="item in summaryItems" :key="item.label">
        <dt>{{ item.label }}</dt>
        <dd>
          <DtTag
            v-if="item.intent && item.intent !== 'neutral'"
            size="sm"
            :intent="item.intent"
            class="max-w-full truncate"
            :title="displayValue(item)"
          >
            {{ displayValue(item) }}
          </DtTag>
          <span
            v-else
            class="block truncate text-xs text-text-secondary"
            :title="displayValue(item)"
          >
            {{ displayValue(item) }}
          </span>
        </dd>
      </template>
    </dl>
  </div>
</template>

<style scoped lang="scss">
.dt-sub-summary {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: center;
  gap: 6px 10px;
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  font-size: var(--font-size-caption);

  dt {
    color: var(--text-secondary);
  }

  dd {
    min-width: 0;
    margin: 0;
  }
}
</style>
