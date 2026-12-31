<script setup lang="ts">
/**
 * @fileoverview 素材库「特效」浏览、多维筛选、分页、导入、引用查看、阻塞删除与打开配置台视图。
 */
import {
  EFFECT_PLUGIN_CATEGORIES,
  EFFECT_PLUGIN_SOURCES,
  EFFECT_PLUGIN_STATUSES,
  type DtDataColumn,
  type DtDataViewEmpty,
  type EffectPlugin,
  type EffectPluginImportResult,
} from '@dt/contracts'
import {
  DtButton,
  DtDataView,
  DtIcon,
  DtIconButton,
  DtInput,
  DtSelect,
  DtTag,
} from '@dt/ui'
import {
  computed,
  defineAsyncComponent,
  inject,
  onMounted,
  onUnmounted,
  ref,
} from 'vue'
import { routeLocationKey, routerKey } from 'vue-router'

import { useViewMode } from '@/composables/useViewMode'
import { formatDateTime } from '@/utils/datetime'
import { CATEGORY_LABELS, STATUS_META } from '../scripts/effectPluginHelpers'
import {
  EFFECT_PLUGIN_PAGE_SIZE_OPTIONS,
  useEffectPluginCatalog,
} from '../scripts/useEffectPluginCatalog'
import EffectPluginCover from './EffectPluginCover.vue'
import EffectPluginDeleteDialog from './EffectPluginDeleteDialog.vue'
import EffectPluginImportDialog from './EffectPluginImportDialog.vue'
import EffectPluginRefsPopover from './EffectPluginRefsPopover.vue'

const EffectPluginStudioDialog = defineAsyncComponent(
  () => import('./EffectPluginStudioDialog.vue'),
)

const props = withDefaults(
  defineProps<{
    canManagePlugins: boolean
    canManageAssets: boolean
    /** 外壳页头已提供「导入特效」主按钮时隐藏工具栏内重复入口。 */
    hideToolbarImport?: boolean
  }>(),
  { hideToolbarImport: false },
)

const emit = defineEmits<{ openModel: [modelId: string] }>()

// 列表视图列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '特效名称' },
  { key: 'category', label: '场景分类', width: '7rem' },
  { key: 'source', label: '来源', width: '6.5rem' },
  { key: 'status', label: '状态', width: '6rem' },
  { key: 'referenceCount', label: '使用模型', width: '7.5rem', align: 'right' },
  { key: 'updatedAt', label: '更新时间', width: '11rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '10.5rem',
    card: 'actions',
  },
]

// 分类筛选下拉选项
const CATEGORY_OPTIONS = [
  { value: '', label: '全部分类' },
  ...EFFECT_PLUGIN_CATEGORIES.map((c) => ({
    value: c,
    label: CATEGORY_LABELS[c],
  })),
]

// 来源筛选下拉选项
const SOURCE_OPTIONS = [
  { value: '', label: '全部来源' },
  { value: 'builtin', label: '系统内置' },
  { value: 'uploaded', label: '自定义导入' },
]

// 状态筛选下拉选项
const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  ...EFFECT_PLUGIN_STATUSES.map((s) => ({
    value: s,
    label: STATUS_META[s].label,
  })),
]

const SEARCH_DEBOUNCE_MS = 300 // 搜索输入延迟触发毫秒数
const route = inject(routeLocationKey, null)
const router = inject(routerKey, null)
const view = useViewMode('effect-plugins', 'card')
const catalog = useEffectPluginCatalog()

const importOpen = ref(false)
const studioPluginId = ref<string | null>(null)
const studioSecurityWarnings = ref<string[]>([])
const deleteTarget = ref<EffectPlugin | null>(null)
let searchTimer: ReturnType<typeof setTimeout> | null = null

/** 打开导入特效包弹窗。 */
function openImport(): void {
  importOpen.value = true
}

defineExpose({ openImport })

const hasFilters = computed(
  () =>
    catalog.keyword.value !== '' ||
    catalog.category.value !== '' ||
    catalog.source.value !== '' ||
    catalog.status.value !== '',
)

const paginationState = computed(() =>
  !catalog.hasLoaded.value
    ? null
    : {
        page: catalog.page.value,
        size: catalog.size.value,
        total: catalog.total.value,
        sizeOptions: EFFECT_PLUGIN_PAGE_SIZE_OPTIONS,
      },
)

const emptyState = computed<DtDataViewEmpty>(() =>
  hasFilters.value
    ? {
        icon: 'search',
        title: '未找到匹配的特效',
        hint: '请调整关键词或筛选条件，或清空筛选查看全部特效。',
      }
    : {
        icon: 'sparkles',
        title: '暂无可用特效',
        hint: props.canManagePlugins
          ? '点击右上角「导入特效」上传 .dtefx.zip 扩展新特效。'
          : '等待管理员导入并发布三维特效。',
      },
)

/**
 * 打开指定特效插件的预览与配置台。
 * @param plugin 目标特效插件
 */
function openStudio(plugin: EffectPlugin): void {
  studioSecurityWarnings.value = []
  studioPluginId.value = plugin.id
}

/**
 * 响应配置台开关状态变化，关闭时清理当前状态。
 * @param open 配置台是否打开
 */
function onStudioToggle(open: boolean): void {
  if (open) return
  studioPluginId.value = null
  studioSecurityWarnings.value = []
}

/**
 * 生成删除按钮的无障碍提示文案。
 * @param plugin 目标特效插件
 */
function deleteButtonLabel(plugin: EffectPlugin): string {
  return plugin.referenceCount > 0
    ? `删除特效（正被 ${plugin.referenceCount} 个模型使用）`
    : `删除特效 ${plugin.name}`
}

/**
 * 打开删除确认弹窗。
 * @param plugin 待删除的特效插件
 */
function openDeleteDialog(plugin: EffectPlugin): void {
  deleteTarget.value = plugin
}

/**
 * 插件删除完成后刷新列表并按需关闭配置台。
 * @param pluginId 已删除的插件 ID
 */
function onPluginDeleted(pluginId: string): void {
  if (studioPluginId.value === pluginId) {
    studioPluginId.value = null
    studioSecurityWarnings.value = []
  }
  void catalog.reload()
}

/**
 * 导入成功后刷新列表，无安全提示时自动打开配置台。
 * @param result 导入结果
 */
function onImported(result: EffectPluginImportResult): void {
  void catalog.resetPageAndReload()
  if (result.securityWarnings.length === 0) {
    studioSecurityWarnings.value = []
    studioPluginId.value = result.plugin.id
  }
}

/**
 * 携带安全提示打开刚导入插件的配置台。
 * @param payload 插件 ID 与安全提示列表
 */
function onOpenImportedStudio(payload: {
  pluginId: string
  warnings: readonly string[]
}): void {
  studioSecurityWarnings.value = [...payload.warnings]
  studioPluginId.value = payload.pluginId
}

/**
 * 更新列表中指定插件的封面地址。
 * @param pluginId 插件 ID
 * @param thumbnailUrl 新的封面地址
 */
function onCoverUpdated(pluginId: string, thumbnailUrl: string): void {
  catalog.updateThumbnail(pluginId, thumbnailUrl)
}

/**
 * 关闭子弹窗并通知父级打开目标模型。
 * @param modelId 目标模型 ID
 */
function onChildOpenModel(modelId: string): void {
  studioPluginId.value = null
  studioSecurityWarnings.value = []
  deleteTarget.value = null
  emit('openModel', modelId)
}

/**
 * 更新路由查询参数并跳转至目标模型。
 * @param modelId 目标模型 ID
 */
function navigateToModel(modelId: string): void {
  if (router !== null && route !== null) {
    void router.replace({
      query: { ...route.query, kind: 'model', assetId: modelId },
    })
  }
  onChildOpenModel(modelId)
}

/** 取消待执行的延迟搜索。 */
function cancelSearchDebounce(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
}

/**
 * 响应搜索关键词输入并延迟触发查询。
 * @param text 输入的搜索关键词
 */
function onKeywordInput(text: string): void {
  catalog.keyword.value = text
  cancelSearchDebounce()
  searchTimer = setTimeout(() => {
    searchTimer = null
    void catalog.resetPageAndReload()
  }, SEARCH_DEBOUNCE_MS)
}

/** 立即按当前关键词执行搜索。 */
function onSearchNow(): void {
  cancelSearchDebounce()
  void catalog.resetPageAndReload()
}

/** 清空全部筛选条件并重新加载列表。 */
function onClearFilters(): void {
  cancelSearchDebounce()
  catalog.clearFilters()
}

/**
 * 按场景分类筛选列表。
 * @param val 选中的分类值
 */
function onSelectCategory(val: string): void {
  catalog.category.value =
    EFFECT_PLUGIN_CATEGORIES.find((item) => item === val) ?? ''
  void catalog.resetPageAndReload()
}

/**
 * 按插件来源筛选列表。
 * @param val 选中的来源值
 */
function onSelectSource(val: string): void {
  catalog.source.value =
    EFFECT_PLUGIN_SOURCES.find((item) => item === val) ?? ''
  void catalog.resetPageAndReload()
}

/**
 * 按插件状态筛选列表。
 * @param val 选中的状态值
 */
function onSelectStatus(val: string): void {
  catalog.status.value =
    EFFECT_PLUGIN_STATUSES.find((item) => item === val) ?? ''
  void catalog.resetPageAndReload()
}

onMounted(() => void catalog.reload())
onUnmounted(cancelSearchDebounce)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3">
    <DtDataView
      v-model:view="view"
      class="min-h-0 flex-1"
      :columns="COLUMNS"
      :rows="catalog.items.value"
      :loading="catalog.loading.value"
      :error="catalog.error.value || null"
      :pagination="paginationState"
      :layout="{
        minWidth: '52rem',
        fixedLayout: true,
        cardColumns: 3,
        cardMinWidth: '18rem',
      }"
      :empty="emptyState"
      @retry="catalog.reload()"
      @update:page="catalog.setPage"
      @update:size="catalog.setSize"
    >
      <template #toolbar>
        <DtInput
          :model-value="catalog.keyword.value"
          class="w-full sm:w-64"
          type="search"
          size="sm"
          placeholder="搜索特效名称或标签"
          aria-label="搜索特效"
          @update:model-value="onKeywordInput"
          @enter="onSearchNow"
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
          :model-value="catalog.source.value"
          class="w-32"
          size="sm"
          aria-label="按来源筛选"
          :options="SOURCE_OPTIONS"
          @update:model-value="onSelectSource"
        />
        <DtSelect
          :model-value="catalog.status.value"
          class="w-32"
          size="sm"
          aria-label="按状态筛选"
          :options="STATUS_OPTIONS"
          @update:model-value="onSelectStatus"
        />
        <DtButton
          v-if="hasFilters"
          variant="ghost"
          intent="neutral"
          size="sm"
          @click="onClearFilters"
        >
          清空筛选
        </DtButton>
        <DtIconButton
          icon="refresh-cw"
          label="刷新特效列表"
          variant="outline"
          intent="neutral"
          size="sm"
          :disabled="catalog.loading.value"
          @click="catalog.reload()"
        />
        <DtButton
          v-if="canManagePlugins && !hideToolbarImport"
          icon="upload"
          size="sm"
          @click="openImport"
        >
          导入特效
        </DtButton>
      </template>

      <template #summary>
        <span class="text-xs text-text-secondary" role="status">
          共 {{ catalog.total.value }} 个特效 · 本页
          {{ catalog.items.value.length }} 个
        </span>
      </template>

      <template #card="{ row }">
        <article class="dt-plugin-card">
          <EffectPluginCover :plugin="row" @open="openStudio(row)" />

          <div class="flex items-start justify-between gap-2 pt-0.5">
            <h3
              class="m-0 min-w-0 flex-1 truncate text-sm font-semibold text-text-primary"
              :title="row.name"
            >
              {{ row.name }}
            </h3>
            <DtTag class="shrink-0" size="sm">
              {{ row.source === 'builtin' ? '系统内置' : '自定义导入' }}
            </DtTag>
          </div>

          <p class="dt-plugin-card__desc m-0 text-xs text-text-secondary">
            {{ row.description || '暂无特效说明' }}
          </p>

          <div
            v-if="row.tags.length > 0"
            class="flex flex-wrap items-center gap-1"
          >
            <DtTag v-for="tag in row.tags.slice(0, 2)" :key="tag" size="sm">
              {{ tag }}
            </DtTag>
          </div>

          <footer class="mt-auto flex items-center justify-between gap-2 pt-2">
            <EffectPluginRefsPopover
              :plugin-id="row.id"
              :plugin-name="row.name"
              :reference-count="row.referenceCount"
              @open-model="onChildOpenModel"
            />
            <div class="flex items-center gap-1">
              <DtIconButton
                v-if="canManagePlugins && row.source !== 'builtin'"
                icon="trash"
                variant="ghost"
                intent="danger"
                size="sm"
                :label="deleteButtonLabel(row)"
                @click="openDeleteDialog(row)"
              />
              <DtButton
                size="sm"
                variant="soft"
                icon="sparkles"
                @click="openStudio(row)"
              >
                预览与配置
              </DtButton>
            </div>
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

      <template #cell-source="{ row }">
        <DtTag size="sm">
          {{ row.source === 'builtin' ? '系统内置' : '自定义导入' }}
        </DtTag>
      </template>

      <template #cell-status="{ row }">
        <DtTag :intent="STATUS_META[row.status].intent" size="sm">
          {{ STATUS_META[row.status].label }}
        </DtTag>
      </template>

      <template #cell-referenceCount="{ row }">
        <EffectPluginRefsPopover
          :plugin-id="row.id"
          :plugin-name="row.name"
          :reference-count="row.referenceCount"
          compact
          @open-model="onChildOpenModel"
        />
      </template>

      <template #cell-updatedAt="{ row }">
        {{ formatDateTime(row.updatedAt) }}
      </template>

      <template #cell-actions="{ row }">
        <div class="flex items-center justify-end gap-1">
          <DtIconButton
            v-if="canManagePlugins && row.source !== 'builtin'"
            icon="trash"
            variant="ghost"
            intent="danger"
            size="sm"
            :label="deleteButtonLabel(row)"
            @click="openDeleteDialog(row)"
          />
          <DtButton
            size="sm"
            variant="ghost"
            icon="sparkles"
            @click="openStudio(row)"
          >
            预览与配置
          </DtButton>
        </div>
      </template>
    </DtDataView>

    <EffectPluginImportDialog
      v-if="canManagePlugins"
      v-model="importOpen"
      :esm-enabled="catalog.esmEnabled.value"
      @imported="onImported"
      @open-studio="onOpenImportedStudio"
    />

    <EffectPluginDeleteDialog
      :model-value="deleteTarget !== null"
      :plugin="deleteTarget"
      @update:model-value="$event || (deleteTarget = null)"
      @deleted="onPluginDeleted"
      @open-model="onChildOpenModel"
    />

    <EffectPluginStudioDialog
      :model-value="studioPluginId !== null"
      :plugin-id="studioPluginId"
      :can-manage-plugins="canManagePlugins"
      :can-manage-assets="canManageAssets"
      :security-warnings="studioSecurityWarnings"
      @update:model-value="onStudioToggle"
      @changed="catalog.reload()"
      @cover-updated="onCoverUpdated"
      @open-model="navigateToModel"
    />
  </div>
</template>

<style scoped lang="scss">
.dt-plugin-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  padding: 12px;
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
