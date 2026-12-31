<script setup lang="ts">
/** @fileoverview 按类型浏览、查找和管理大屏与孪生共用的素材。 */
import type { DtDataColumn } from '@dt/contracts'
import {
  DtButton,
  DtDataView,
  DtIcon,
  DtIconButton,
  DtInput,
  DtNotice,
  DtPagination,
  DtSegmented,
  DtSpinner,
  DtTag,
} from '@dt/ui'
import { computed, defineAsyncComponent, ref } from 'vue'

import { AppShell } from '@/components/layout'
import { useViewMode } from '@/composables/useViewMode'
import { formatDateTime } from '@/utils/datetime'
import { formatSize } from '@/utils/filesize'
import AssetDetailDialog from './components/AssetDetailDialog.vue'
import AssetGalleryCard from './components/AssetGalleryCard.vue'
import AssetPreview from './components/AssetPreview.vue'
import AssetQuickActions from './components/AssetQuickActions.vue'
import AssetUploadDialog from './components/AssetUploadDialog.vue'
import EffectPluginCatalog from './components/EffectPluginCatalog.vue'
import { EFFECT_PLUGIN_TAB, assetFormat } from './scripts/assetsView'
import { useAssetsPage } from './scripts/useAssetsPage'

const EffectWorkspaceDialog = defineAsyncComponent({
  loader: () => import('./components/EffectWorkspaceDialog.vue'),
  loadingComponent: DtSpinner,
})

// 素材列表列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'preview', label: '缩略图', width: '5rem' },
  { key: 'name', label: '名称' },
  { key: 'format', label: '格式', width: '6rem' },
  { key: 'size', label: '大小', width: '6rem', align: 'right' },
  { key: 'createdAt', label: '上传时间', width: '11rem' },
  { key: 'createdBy', label: '上传人', width: '8rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '8rem',
    card: 'actions',
  },
]

const view = useViewMode('assets', 'card')
const page = useAssetsPage()
const library = page.library
const uploadOpen = ref(false)
const uploadKindOptions = computed(() =>
  page.kindOptions.value.filter((option) => option.value !== EFFECT_PLUGIN_TAB),
)
const effectCatalogRef = ref<InstanceType<typeof EffectPluginCatalog> | null>(
  null,
)

/** 模型特效增删或保存后刷新当前素材列表以同步特效计数。 */
function refreshAssetList(): void {
  if (page.tab.value !== EFFECT_PLUGIN_TAB) {
    void library.reload(page.kind.value)
  }
}
</script>

<template>
  <AppShell
    title="素材库"
    subtitle="大屏与孪生共用的图片、图标、三维模型与特效"
  >
    <template #actions>
      <DtButton
        v-if="page.canManage.value && page.tab.value !== EFFECT_PLUGIN_TAB"
        icon="upload"
        size="sm"
        @click="uploadOpen = true"
      >
        {{ library.isUploading.value ? '查看上传' : '上传素材' }}
      </DtButton>
      <DtButton
        v-else-if="
          page.canManagePlugins.value && page.tab.value === EFFECT_PLUGIN_TAB
        "
        icon="upload"
        size="sm"
        @click="effectCatalogRef?.openImport()"
      >
        导入特效
      </DtButton>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtNotice
        v-if="
          page.tab.value !== EFFECT_PLUGIN_TAB && library.error.value !== ''
        "
        intent="danger"
      >
        {{ library.error.value }}
      </DtNotice>

      <DtSegmented
        :model-value="page.tab.value"
        :options="page.kindOptions.value"
        variant="tabs"
        aria-label="素材类型"
        @update:model-value="page.selectKind"
      />

      <EffectPluginCatalog
        v-if="page.tab.value === EFFECT_PLUGIN_TAB"
        ref="effectCatalogRef"
        :can-manage-plugins="page.canManagePlugins.value"
        :can-manage-assets="page.canManage.value"
        hide-toolbar-import
        @open-model="page.openModelById"
      />

      <DtDataView
        v-else
        v-model:view="view"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :rows="library.assets.value"
        :loading="library.isLoading.value"
        :error="
          library.listFailure.value?.mode === 'reset'
            ? library.listFailure.value.message
            : null
        "
        :layout="{
          minWidth: '54rem',
          fixedLayout: true,
          cardColumns: 'auto',
          cardMinWidth: page.cardMinWidth.value,
        }"
        :empty="page.empty.value"
        @retry="library.retry()"
      >
        <template #toolbar>
          <DtInput
            class="w-full sm:w-80"
            :model-value="page.draftKeyword.value"
            type="search"
            size="sm"
            placeholder="搜索当前类型的素材名称"
            aria-label="按名称搜索素材"
            @update:model-value="page.typeKeyword"
            @enter="page.searchNow"
          >
            <template #leading><DtIcon name="search" :size="16" /></template>
          </DtInput>
          <DtButton
            v-if="page.draftKeyword.value !== ''"
            variant="ghost"
            intent="neutral"
            size="sm"
            @click="page.clearSearch"
          >
            清空搜索
          </DtButton>
          <DtIconButton
            icon="refresh-cw"
            label="刷新素材列表"
            variant="outline"
            intent="neutral"
            size="sm"
            :disabled="library.isLoading.value"
            @click="page.searchNow"
          />
          <DtButton
            v-if="page.canManage.value && library.finishedUploads.value > 0"
            variant="ghost"
            intent="neutral"
            size="sm"
            @click="uploadOpen = true"
          >
            上传记录
          </DtButton>
        </template>

        <template #summary>
          <span class="text-xs text-text-secondary" role="status">
            <template v-if="library.isLoading.value">正在加载素材</template>
            <template v-else-if="library.listFailure.value?.mode !== 'reset'">
              第 {{ library.page.value }} 页 · 本页
              {{ library.assets.value.length }} 项
            </template>
          </span>
        </template>

        <template #card="{ row }">
          <AssetGalleryCard
            :asset="row"
            @open="page.openDetail(row)"
            @copy="page.copyRef(row)"
            @download="page.download(row)"
          />
        </template>

        <template #cell-preview="{ row }"
          ><AssetPreview :asset="row"
        /></template>

        <template #cell-name="{ row }">
          <div class="flex min-w-0 items-center gap-2">
            <DtButton
              variant="ghost"
              size="sm"
              class="min-w-0 max-w-full justify-start! px-0!"
              :title="row.name"
              @click="page.openDetail(row)"
            >
              <span class="block truncate">{{ row.name }}</span>
            </DtButton>
            <DtTag
              v-if="row.kind === 'model' && (row.effectCount ?? 0) > 0"
              size="sm"
              intent="info"
              class="shrink-0"
            >
              含 {{ row.effectCount }} 套特效
            </DtTag>
          </div>
        </template>

        <template #cell-format="{ row }">
          <DtTag mono size="sm">{{ assetFormat(row) }}</DtTag>
        </template>

        <template #cell-size="{ row }">{{
          formatSize(row.sizeBytes)
        }}</template>

        <template #cell-createdAt="{ row }">{{
          formatDateTime(row.createdAt)
        }}</template>

        <template #cell-createdBy="{ row }">
          <span class="block truncate" :title="row.createdBy">{{
            row.createdBy
          }}</span>
        </template>

        <template #cell-actions="{ row }">
          <div class="flex justify-end gap-1">
            <DtIconButton
              icon="eye"
              label="预览"
              variant="ghost"
              intent="primary"
              size="sm"
              @click="page.openDetail(row)"
            />
            <AssetQuickActions
              @copy="page.copyRef(row)"
              @download="page.download(row)"
            />
          </div>
        </template>

        <template #pagination>
          <DtNotice
            v-if="library.listFailure.value?.mode === 'page'"
            intent="danger"
          >
            {{ library.listFailure.value.message }}
            <DtButton
              size="sm"
              variant="ghost"
              intent="neutral"
              @click="library.retry()"
            >
              重试
            </DtButton>
          </DtNotice>
          <DtPagination
            class="dt-data-view__pager shrink-0"
            :page="library.page.value"
            :size="library.size.value"
            :size-options="page.pageSizeOptions.value"
            :cursor="{
              count: library.assets.value.length,
              hasNext: library.hasMore.value,
            }"
            :disabled="library.isLoading.value"
            aria-label="素材分页"
            @update:page="(next) => void library.goToPage(next)"
            @update:size="(next) => void page.setPageSize(next)"
          />
        </template>
      </DtDataView>
    </div>

    <AssetUploadDialog
      v-if="page.canManage.value"
      v-model="uploadOpen"
      :kind="page.kind.value"
      :kind-options="uploadKindOptions"
      :kind-label="page.kindLabel.value"
      :spec="library.spec.value"
      :jobs="library.uploads.value"
      :finished="library.finishedUploads.value"
      @select-kind="page.selectKind"
      @upload="page.addFiles"
      @cancel="library.cancelUploads"
      @clear="library.clearFinishedUploads"
    />

    <AssetDetailDialog
      :model-value="page.detail.value !== null"
      :asset="page.detail.value"
      :can-manage="page.canManage.value"
      :kind-label="page.detailKindLabel.value"
      :is-recompressing="page.isRecompressing.value"
      :is-renaming="page.isRenaming.value"
      :is-removing="page.isRemoving.value"
      :operation-error="page.detailError.value"
      @update:model-value="page.closeDetail"
      @recompress="page.recompressDetail"
      @rename="page.rename"
      @replaced="page.replaced"
      @copy="page.copyDetail"
      @download="page.downloadDetail"
      @remove="page.removeDetail"
      @create-effect="page.openEffectWorkspace(null)"
      @edit-effect="page.openEffectWorkspace($event)"
      @effects-changed="refreshAssetList"
    />

    <EffectWorkspaceDialog
      v-if="page.workspace.value.open && page.workspace.value.asset !== null"
      mode="model"
      :model-value="page.workspace.value.open"
      :asset="page.workspace.value.asset"
      :effect="page.workspace.value.effect"
      :return-to-model-id="page.workspace.value.returnToModelId"
      :can-manage-plugins="page.canManagePlugins.value"
      :can-manage-assets="page.canManage.value"
      @update:model-value="$event || page.closeEffectWorkspace()"
      @saved="refreshAssetList"
      @return-to-model="page.closeEffectWorkspace()"
    />
  </AppShell>
</template>
