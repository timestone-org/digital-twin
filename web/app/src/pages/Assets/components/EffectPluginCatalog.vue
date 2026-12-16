<script setup lang="ts">
/**
 * @fileoverview 素材库「特效插件」浏览、筛选、导入与打开试演台视图。
 */
import {
  EFFECT_PLUGIN_CATEGORIES,
  EFFECT_PLUGIN_RUNTIMES,
  type DtDataColumn,
  type DtDataViewEmpty,
  type EffectPlugin,
  type EffectPluginCategory,
  type EffectPluginImportResult,
  type EffectPluginRuntime,
  type EffectPluginSource,
} from '@dt/contracts'
import {
  DtButton,
  DtDataView,
  DtIcon,
  DtIconButton,
  DtInput,
  DtNotice,
  DtSelect,
  DtTag,
} from '@dt/ui'
import { computed, onMounted, ref } from 'vue'

import { useViewMode } from '@/composables/useViewMode'
import { formatDateTime } from '@/utils/datetime'
import {
  CATEGORY_LABELS,
  RUNTIME_LABELS,
  STATUS_META,
} from '../scripts/effectPluginHelpers'
import { useEffectPluginCatalog } from '../scripts/useEffectPluginCatalog'
import EffectPluginImportDialog from './EffectPluginImportDialog.vue'
import EffectPluginStudioDialog from './EffectPluginStudioDialog.vue'

const props = defineProps<{
  canManagePlugins: boolean
  canManageAssets: boolean
}>()

const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '插件名称' },
  { key: 'category', label: '分类', width: '7rem' },
  { key: 'runtime', label: '运行时', width: '8rem' },
  { key: 'status', label: '状态', width: '6rem' },
  { key: 'latestVersion', label: '版本', width: '6rem' },
  { key: 'referenceCount', label: '引用数', width: '5rem', align: 'right' },
  { key: 'updatedAt', label: '更新时间', width: '11rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '8rem',
    card: 'actions',
  },
]

const CATEGORY_OPTIONS = [
  { value: '', label: '全部分类' },
  ...EFFECT_PLUGIN_CATEGORIES.map((c) => ({
    value: c,
    label: CATEGORY_LABELS[c],
  })),
]

const RUNTIME_OPTIONS = [
  { value: '', label: '全部运行时' },
  ...EFFECT_PLUGIN_RUNTIMES.map((r) => ({
    value: r,
    label: RUNTIME_LABELS[r],
  })),
]

const SOURCE_OPTIONS = [
  { value: '', label: '全部来源' },
  { value: 'builtin', label: '系统内置' },
  { value: 'uploaded', label: '用户导入' },
]

const view = useViewMode('effect-plugins', 'card')
const catalog = useEffectPluginCatalog()
const importOpen = ref(false)
const studioPluginId = ref<string | null>(null)

const hasFilters = computed(
  () =>
    catalog.keyword.value !== '' ||
    catalog.category.value !== '' ||
    catalog.runtime.value !== '' ||
    catalog.source.value !== '',
)

const emptyState = computed<DtDataViewEmpty>(() =>
  hasFilters.value
    ? {
        icon: 'search',
        title: '未找到匹配的特效插件',
        hint: '请调整关键词或筛选条件，或清空筛选查看全部插件。',
      }
    : {
        icon: 'sparkles',
        title: '暂无特效插件',
        hint: props.canManagePlugins
          ? '点击右上角「导入插件包」上传 .dtefx.zip 扩展新特效。'
          : '等待管理员导入并发布三维特效插件。',
      },
)

function openStudio(plugin: EffectPlugin): void {
  studioPluginId.value = plugin.id
}

function onImported(result: EffectPluginImportResult): void {
  void catalog.reloadFromFirstPage()
  studioPluginId.value = result.plugin.id
}

function onSelectCategory(val: string): void {
  catalog.category.value = val as EffectPluginCategory | ''
  void catalog.reloadFromFirstPage()
}

function onSelectRuntime(val: string): void {
  catalog.runtime.value = val as EffectPluginRuntime | ''
  void catalog.reloadFromFirstPage()
}

function onSelectSource(val: string): void {
  catalog.source.value = val as EffectPluginSource | ''
  void catalog.reloadFromFirstPage()
}

onMounted(() => void catalog.reload())
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3">
    <DtNotice v-if="catalog.error.value !== ''" intent="danger" role="alert">
      {{ catalog.error.value }}
    </DtNotice>

    <DtDataView
      v-model:view="view"
      class="min-h-0 flex-1"
      :columns="COLUMNS"
      :rows="catalog.items.value"
      :loading="catalog.loading.value"
      :error="catalog.error.value || null"
      :pagination="{
        page: catalog.page.value,
        size: catalog.size.value,
        total: catalog.total.value,
      }"
      :layout="{
        minWidth: '58rem',
        fixedLayout: true,
        cardColumns: 3,
        cardMinWidth: '18rem',
      }"
      :empty="emptyState"
      @retry="catalog.reload()"
      @update:page="(next) => void catalog.goToPage(next)"
      @update:size="(next) => void catalog.setSize(next)"
    >
      <template #toolbar>
        <DtInput
          v-model="catalog.keyword.value"
          class="w-full sm:w-64"
          type="search"
          size="sm"
          placeholder="搜索插件名称或标识"
          aria-label="搜索特效插件"
          @enter="void catalog.reloadFromFirstPage()"
        >
          <template #leading><DtIcon name="search" :size="16" /></template>
        </DtInput>
        <DtSelect
          :model-value="catalog.category.value"
          class="w-32"
          size="sm"
          aria-label="按分类筛选"
          :options="CATEGORY_OPTIONS"
          @update:model-value="onSelectCategory"
        />
        <DtSelect
          :model-value="catalog.runtime.value"
          class="w-36"
          size="sm"
          aria-label="按运行时筛选"
          :options="RUNTIME_OPTIONS"
          @update:model-value="onSelectRuntime"
        />
        <DtSelect
          :model-value="catalog.source.value"
          class="w-32"
          size="sm"
          aria-label="按来源筛选"
          :options="SOURCE_OPTIONS"
          @update:model-value="onSelectSource"
        />
        <DtButton
          v-if="hasFilters"
          variant="ghost"
          intent="neutral"
          size="sm"
          @click="catalog.clearFilters()"
        >
          清空筛选
        </DtButton>
        <DtIconButton
          icon="refresh-cw"
          label="刷新特效插件列表"
          variant="outline"
          intent="neutral"
          size="sm"
          :disabled="catalog.loading.value"
          @click="catalog.reload()"
        />
        <DtButton
          v-if="canManagePlugins"
          icon="upload"
          size="sm"
          @click="importOpen = true"
        >
          导入插件包
        </DtButton>
      </template>

      <template #summary>
        <span class="text-xs text-text-secondary" role="status">
          共 {{ catalog.total.value }} 个特效插件 · 本页
          {{ catalog.items.value.length }} 个
        </span>
      </template>

      <template #card="{ row }">
        <article class="dt-plugin-card">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <h3
                class="m-0 truncate text-sm font-semibold text-text-primary"
                :title="row.name"
              >
                {{ row.name }}
              </h3>
              <p
                class="mt-0.5 mb-0 truncate font-mono text-xs text-text-disabled"
                :title="row.slug"
              >
                {{ row.slug }}
              </p>
            </div>
            <DtTag :intent="STATUS_META[row.status].intent" size="sm">
              {{ STATUS_META[row.status].label }}
            </DtTag>
          </div>

          <p class="dt-plugin-card__desc m-0 text-xs text-text-secondary">
            {{ row.description || '暂无插件说明' }}
          </p>

          <div class="flex flex-wrap items-center gap-1">
            <DtTag size="sm">{{ CATEGORY_LABELS[row.category] }}</DtTag>
            <DtTag size="sm" intent="info">{{
              RUNTIME_LABELS[row.runtime]
            }}</DtTag>
            <DtTag size="sm" mono>v{{ row.latestVersion }}</DtTag>
            <DtTag size="sm">
              {{ row.source === 'builtin' ? '系统内置' : '用户导入' }}
            </DtTag>
          </div>

          <footer class="mt-auto flex items-center justify-between gap-2 pt-2">
            <span class="text-xs text-text-disabled">
              {{ row.referenceCount }} 个模型引用
            </span>
            <DtButton
              size="sm"
              variant="soft"
              icon="sparkles"
              @click="openStudio(row)"
            >
              试演与配置
            </DtButton>
          </footer>
        </article>
      </template>

      <template #cell-name="{ row }">
        <DtButton
          variant="ghost"
          size="sm"
          class="max-w-full justify-start! px-0!"
          :title="row.name"
          @click="openStudio(row)"
        >
          <span class="block truncate">{{ row.name }}</span>
        </DtButton>
      </template>

      <template #cell-category="{ row }">
        <DtTag size="sm">{{ CATEGORY_LABELS[row.category] }}</DtTag>
      </template>

      <template #cell-runtime="{ row }">
        <DtTag size="sm" intent="info">{{ RUNTIME_LABELS[row.runtime] }}</DtTag>
      </template>

      <template #cell-status="{ row }">
        <DtTag :intent="STATUS_META[row.status].intent" size="sm">
          {{ STATUS_META[row.status].label }}
        </DtTag>
      </template>

      <template #cell-latestVersion="{ row }">
        <DtTag mono size="sm">v{{ row.latestVersion }}</DtTag>
      </template>

      <template #cell-referenceCount="{ row }">
        {{ row.referenceCount }}
      </template>

      <template #cell-updatedAt="{ row }">
        {{ formatDateTime(row.updatedAt) }}
      </template>

      <template #cell-actions="{ row }">
        <div class="flex justify-end gap-1">
          <DtButton
            size="sm"
            variant="ghost"
            icon="sparkles"
            @click="openStudio(row)"
          >
            试演配置
          </DtButton>
        </div>
      </template>
    </DtDataView>

    <EffectPluginImportDialog
      v-if="canManagePlugins"
      v-model="importOpen"
      :esm-enabled="catalog.esmEnabled.value"
      @imported="onImported"
    />

    <EffectPluginStudioDialog
      :model-value="studioPluginId !== null"
      :plugin-id="studioPluginId"
      :can-manage-plugins="canManagePlugins"
      :can-manage-assets="canManageAssets"
      @update:model-value="$event || (studioPluginId = null)"
      @changed="catalog.reload()"
    />
  </div>
</template>

<style scoped lang="scss">
.dt-plugin-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  padding: 14px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-base);
  transition: border-color 0.15s ease;

  &:hover {
    border-color: var(--border-focus);
  }

  &__desc {
    display: -webkit-box;
    overflow: hidden;
    min-height: 2.25rem;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }
}
</style>
