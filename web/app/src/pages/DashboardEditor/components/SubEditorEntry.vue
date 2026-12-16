<script setup lang="ts">
/**
 * @fileoverview 整页子编辑器的入口按钮与泛型摘要卡片：某个 config 键复杂到两列表单表达不了时，
 * 属性面板在那个字段的位置画这一块，而不是画通用控件。
 *
 * ⚠ 这里对被接管的那段 config 一无所知，也不许知道：认的是 manifest 上的
 * `subEditor` 与 `subEditorSummary` 声明。一旦在这里按模块类型分支，
 * 第三方模块就永远开不出自己的子编辑器——而且既不报错也不失败。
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
    /** 被接管的那段 config 的当前值，只用来判断配没配过。 */
    value: unknown
    summary?: readonly ModuleSubEditorSummaryItem[] | undefined
  }>(),
  { summary: () => [] },
)

const open = useOpenSubEditor()

/** 配过没有：非空对象即算配过。不解读内容，那是子编辑器的事。 */
const configured = computed(
  () =>
    typeof props.value === 'object' &&
    props.value !== null &&
    Object.keys(props.value).length > 0,
)

const summaryItems = computed(() => props.summary ?? [])
const resolvedNames = ref<Record<string, string>>({})
const summaryFetch = useRacedFetch()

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
