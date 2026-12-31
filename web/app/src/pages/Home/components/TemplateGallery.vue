<script setup lang="ts">
/** @fileoverview 大屏模板列表视图，支持模板加载、选择与删除。 */

import { onUnmounted, ref, watch } from 'vue'
import { DtButton, DtIcon, DtPageState } from '@dt/ui'
import type { DashboardTemplateSummary } from '@dt/contracts'

import { listDashboardTemplates } from '@/api/dashboardTemplates'
import { useRacedFetch } from '@/composables/useRacedFetch'

const props = withDefaults(
  defineProps<{
    /** 是否激活并加载模板列表。 */
    active: boolean
    selectedId?: string | null
    deletable?: boolean
  }>(),
  { selectedId: null, deletable: false },
)

const emit = defineEmits<{
  select: [template: DashboardTemplateSummary]
  delete: [template: DashboardTemplateSummary]
}>()

const PAGE_SIZE = 100 // 单次拉取的模板数量上限

const templates = ref<DashboardTemplateSummary[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const raced = useRacedFetch()
let disposed = false

/** 加载大屏模板列表。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = null
  await raced.run(() => listDashboardTemplates({ size: PAGE_SIZE }), {
    ok: (page) => {
      if (!disposed) templates.value = page.items
    },
    fail: (caught) => {
      if (!disposed) {
        error.value = caught instanceof Error ? caught.message : '加载模板失败'
      }
    },
    settled: () => {
      if (!disposed) loading.value = false
    },
  })
}

watch(
  () => props.active,
  (active) => {
    if (active) void load()
  },
  { immediate: true },
)

onUnmounted(() => {
  disposed = true
})

defineExpose({ reload: load })
</script>

<template>
  <DtPageState
    :loading="loading"
    :error="error"
    :empty="templates.length === 0"
    empty-icon="layers"
    empty-title="暂无大屏模板"
    empty-hint="在大屏卡片菜单中选择「另存为模板」，即可保存当前大屏的配置。"
    @retry="load"
  >
    <div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
      <div
        v-for="template in templates"
        :key="template.id"
        class="dt-tpl"
        :class="{ 'dt-tpl--on': template.id === selectedId }"
      >
        <button
          type="button"
          class="dt-tpl__pick"
          :aria-current="template.id === selectedId ? 'true' : undefined"
          @click="emit('select', template)"
        >
          <img
            v-if="template.thumbnail"
            :src="template.thumbnail"
            alt=""
            class="dt-tpl__shot"
            draggable="false"
          />
          <span v-else class="dt-tpl__shot dt-tpl__shot--blank dt-grid-bg">
            <DtIcon name="layout-grid" :size="24" :stroke-width="1.5" />
          </span>
          <span class="dt-tpl__name">{{ template.name }}</span>
          <span class="dt-tpl__meta">{{ template.category ?? '未分类' }}</span>
        </button>
        <DtButton
          v-if="deletable"
          class="dt-tpl__del"
          size="sm"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除模板"
          title="删除模板"
          @click.stop="emit('delete', template)"
        />
      </div>
    </div>
  </DtPageState>
</template>

<style scoped lang="scss">
.dt-tpl {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-panel);

  &--on {
    border-color: var(--accent-primary);
    box-shadow: 0 0 0 1px var(--accent-primary);
  }

  &__pick {
    display: flex;
    flex-direction: column;
    width: 100%;
    padding: 0 0 8px;
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  &__shot {
    display: block;
    width: 100%;
    aspect-ratio: 16 / 9;
    object-fit: cover;
    background: var(--surface-sunken);

    &--blank {
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--text-disabled);
    }
  }

  &__name {
    margin: 8px 10px 0;
    overflow: hidden;
    font-size: 12px;
    color: var(--text-primary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__meta {
    margin: 2px 10px 0;
    font-size: var(--font-size-caption);
    color: var(--text-disabled);
  }

  &__del {
    position: absolute;
    top: 6px;
    right: 6px;
    background: var(--surface-overlay);
    opacity: 0;
    transition: opacity 0.15s ease;
  }

  &:hover &__del,
  &:focus-within &__del {
    opacity: 1;
  }
}
</style>
