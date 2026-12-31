<script setup lang="ts">
/** @fileoverview 模型引用数量点击浮层：按需查看使用该特效的模型清单并支持跳转。 */
import { DtButton, DtNotice, DtPopover, DtSpinner } from '@dt/ui'
import { inject, onUnmounted, ref, watch } from 'vue'
import { routeLocationKey, routerKey } from 'vue-router'

import {
  listEffectPluginReferences,
  type EffectPluginRef,
} from '@/api/effectPlugins'
import { useRacedFetch } from '@/composables/useRacedFetch'

const props = withDefaults(
  defineProps<{
    pluginId: string
    pluginName: string
    referenceCount: number
    compact?: boolean
  }>(),
  { compact: false },
)

const emit = defineEmits<{ openModel: [assetId: string] }>()

const route = inject(routeLocationKey, null)
const router = inject(routerKey, null)
const raced = useRacedFetch()

const open = ref(false)
const loading = ref(false)
const error = ref('')
const refs = ref<EffectPluginRef[]>([])

/** 加载当前插件的模型引用清单。 */
function loadReferences(): void {
  loading.value = true
  error.value = ''
  void raced.run(
    (signal) => listEffectPluginReferences(props.pluginId, signal),
    {
      ok: (rows) => {
        refs.value = rows
      },
      fail: (caught) => {
        error.value =
          caught instanceof Error ? caught.message : '加载引用模型失败'
      },
      settled: () => {
        loading.value = false
      },
    },
  )
}

watch(open, (isOpen) => {
  if (isOpen) {
    loadReferences()
    return
  }
  raced.cancel()
  loading.value = false
})

watch(
  () => props.pluginId,
  () => {
    raced.cancel()
    open.value = false
    refs.value = []
    error.value = ''
    loading.value = false
  },
)

onUnmounted(raced.cancel)

/**
 * 关闭浮层并跳转到引用该插件的目标模型。
 * @param assetId 目标模型资产 ID
 * @param close 关闭浮层的回调
 */
function onOpenModel(assetId: string, close: () => void): void {
  close()
  if (router !== null && route !== null) {
    void router.replace({
      query: { ...route.query, kind: 'model', assetId },
    })
  }
  emit('openModel', assetId)
}
</script>

<template>
  <DtPopover
    v-if="referenceCount > 0"
    v-model:open="open"
    :panel-label="`引用「${pluginName}」的模型`"
    align="start"
  >
    <template #default="{ toggle, isOpen, panelId }">
      <button
        type="button"
        class="dt-plugin-refs__trigger"
        :aria-expanded="isOpen"
        :aria-controls="panelId"
        @click="toggle"
      >
        {{ referenceCount }} 个模型在用
      </button>
    </template>

    <template #content="{ close }">
      <div class="dt-plugin-refs__panel">
        <p class="dt-plugin-refs__title">
          引用「{{ pluginName }}」的模型（{{ referenceCount }}）
        </p>

        <div v-if="loading" class="flex items-center gap-2 py-2">
          <DtSpinner :size="16" />
          <span class="text-xs text-text-secondary">正在加载引用模型…</span>
        </div>

        <div v-else-if="error !== ''" class="flex flex-col gap-2">
          <DtNotice intent="danger">{{ error }}</DtNotice>
          <DtButton
            size="xs"
            variant="outline"
            intent="neutral"
            @click="loadReferences"
          >
            重试
          </DtButton>
        </div>

        <p
          v-else-if="refs.length === 0"
          class="m-0 text-xs text-text-secondary"
        >
          当前暂无模型引用此特效
        </p>

        <ul v-else class="dt-plugin-refs__list">
          <li
            v-for="item in refs"
            :key="item.effectId"
            class="dt-plugin-refs__item"
          >
            <div class="dt-plugin-refs__meta">
              <span
                class="truncate text-xs font-medium text-text-primary"
                :title="item.assetName"
              >
                {{ item.assetName }}
              </span>
              <span
                class="truncate text-xs text-text-secondary"
                :title="item.effectName"
              >
                方案：{{ item.effectName }}
              </span>
            </div>
            <DtButton
              size="xs"
              variant="soft"
              @click="onOpenModel(item.assetId, close)"
            >
              打开模型
            </DtButton>
          </li>
        </ul>
      </div>
    </template>
  </DtPopover>

  <span v-else class="text-xs text-text-disabled tabular-nums">
    {{ compact ? '0' : '暂未被模型使用' }}
  </span>
</template>

<style scoped lang="scss">
.dt-plugin-refs__trigger {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent-on-surface);
  font-size: var(--font-size-caption);
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;

  &:hover {
    color: var(--accent-secondary);
  }

  &:focus-visible {
    outline: 2px solid var(--border-focus);
    outline-offset: 2px;
    border-radius: var(--radius-sm);
  }
}

.dt-plugin-refs__panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 16rem;
  max-width: 21rem;
}

.dt-plugin-refs__title {
  margin: 0;
  font-size: var(--font-size-compact);
  font-weight: 600;
  color: var(--text-title);
}

.dt-plugin-refs__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 14rem;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}

.dt-plugin-refs__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
}

.dt-plugin-refs__meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
</style>
