<script setup lang="ts">
/** @fileoverview 知识库管理页面，提供知识库维护、文档管理、上传与检索试验功能。 */
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtEmpty,
  DtFilePicker,
  DtNotice,
  DtProgress,
  DtResizableLayout,
  useConfirm,
  useToast,
} from '@dt/ui'

import type { KnowledgeBase, KnowledgeDocument } from '@/api/knowledge'
import { AppShell, PageWarning } from '@/components/layout'
import KnowledgeMascot from '@/features/knowledge/components/KnowledgeMascot.vue'
import { EMBEDDING_PURPOSE } from '@/features/knowledge/embeddingSetup'
import PermGuard from '@/components/PermGuard.vue'
import { useAuthStore } from '@/stores/auth'
import KnowledgeBaseFormDialog from './components/KnowledgeBaseFormDialog.vue'
import KnowledgeBaseHeader from './components/KnowledgeBaseHeader.vue'
import KnowledgeBaseList from './components/KnowledgeBaseList.vue'
import KnowledgeDocumentPreview from './components/KnowledgeDocumentPreview.vue'
import KnowledgeDocumentTable from './components/KnowledgeDocumentTable.vue'
import KnowledgeSearchPanel from './components/KnowledgeSearchPanel.vue'
import KnowledgeSourcesDialog from './components/KnowledgeSourcesDialog.vue'
import { useIngestPolling } from './scripts/useIngestPolling'
import { useKnowledgePage } from './scripts/useKnowledgePage'

const page = useKnowledgePage()
const route = useRoute()
const auth = useAuthStore()
const toast = useToast()
const confirm = useConfirm()

useIngestPolling(page.documents, page.pollDocuments)

const isCreating = ref(false)
const isSubmitting = ref(false)
const isActionBusy = ref(false)
const createError = ref('')
const isSourcesOpen = ref(false)
/** 当前预览的文档；为空时表示弹窗关闭。 */
const previewing = ref<KnowledgeDocument | null>(null)

const canConfigureEmbedding = computed(() =>
  auth.can([PERMISSION_CODES.llmView, PERMISSION_CODES.llmManage], 'all'),
)
const returnBase = computed(() =>
  typeof route.query.baseId === 'string' ? route.query.baseId : '',
)
watch(
  [() => route.path, returnBase],
  ([path, baseId]) => {
    if (path === '/knowledge') void page.reload(baseId)
  },
  { immediate: true },
)

/** 打开新建知识库弹窗并清空旧错误。 */
function openCreate(): void {
  createError.value = ''
  isCreating.value = true
}

/**
 * 在互斥锁保护下执行异步变更操作，防止并发重复触发。
 * @param run 待执行的异步操作
 */
async function runExclusive(run: () => Promise<void>): Promise<void> {
  if (isActionBusy.value) return
  isActionBusy.value = true
  try {
    await run()
  } finally {
    isActionBusy.value = false
  }
}

/**
 * 提交新建知识库，失败时将错误保留在弹窗内展示。
 * @param name 知识库名称
 * @param description 知识库说明
 */
async function createBase(name: string, description: string): Promise<void> {
  isSubmitting.value = true
  try {
    if (await page.create(name, description)) {
      isCreating.value = false
      toast.success('知识库已创建')
    } else {
      createError.value = page.error.value
      page.error.value = ''
    }
  } finally {
    isSubmitting.value = false
  }
}

/**
 * 确认后删除指定知识库。
 * @param base 待删除的知识库
 */
async function dropBase(base: KnowledgeBase): Promise<void> {
  await runExclusive(async () => {
    const accepted = await confirm.ask({
      title: '删除知识库',
      message: `删除知识库「${base.name}」将同时删除其中的文档、文档片段和原件，且无法恢复。`,
      confirmText: '删除',
      danger: true,
    })
    if (!accepted) return
    if (await page.drop(base.id)) toast.success('已删除知识库')
  })
}

/**
 * 上传选中的文档列表并提示成功数量。
 * @param files 待上传的文件集合
 */
async function addFiles(files: readonly File[]): Promise<void> {
  const uploaded = await page.addFiles(files)
  if (uploaded > 0) toast.success(`已传 ${uploaded} 份文档，后台正在处理`)
}

/**
 * 打开指定文档的预览弹窗。
 * @param doc 待预览的文档
 */
function preview(doc: KnowledgeDocument): void {
  previewing.value = doc
}

/**
 * 同步预览弹窗的开关状态，关闭时清空当前选中文档。
 * @param isOpen 弹窗是否打开
 */
function onPreviewOpen(isOpen: boolean): void {
  if (!isOpen) previewing.value = null
}

/**
 * 重新排队解析指定文档。
 * @param doc 待重新解析的文档
 */
async function reparse(doc: KnowledgeDocument): Promise<void> {
  await runExclusive(async () => {
    if (await page.reparse(doc.id)) toast.success('已重新排队解析')
  })
}

/**
 * 确认后删除指定文档。
 * @param doc 待删除的文档
 */
async function removeDocument(doc: KnowledgeDocument): Promise<void> {
  await runExclusive(async () => {
    const accepted = await confirm.ask({
      title: '删除文档',
      message: `删除「${doc.title}」将同时删除文档片段和原件，且无法恢复。`,
      confirmText: '删除',
      danger: true,
    })
    if (!accepted) return
    if (await page.removeDocument(doc.id)) toast.success('已删除文档')
  })
}
</script>

<template>
  <AppShell title="知识库管理" subtitle="手册、规程与外部系统资料的检索底座">
    <template #actions>
      <DtButton
        size="sm"
        variant="ghost"
        intent="neutral"
        :disabled="page.selected.value === null"
        @click="isSourcesOpen = true"
      >
        来源配置
      </DtButton>
      <PermGuard :codes="[PERMISSION_CODES.knowledgeWrite]" explain>
        <DtFilePicker
          :accept="page.accept.value"
          multiple
          :disabled="
            page.selectedId.value === '' ||
            page.upload.value !== null ||
            page.isEmbeddingMissing.value
          "
          :label="page.upload.value === null ? '上传文档' : '上传中…'"
          size="sm"
          @select="addFiles"
        />
      </PermGuard>
      <PermGuard :codes="[PERMISSION_CODES.knowledgeManage]">
        <DtButton
          size="sm"
          variant="solid"
          intent="primary"
          icon="plus"
          @click="openCreate"
        >
          新建知识库
        </DtButton>
      </PermGuard>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4 overflow-y-auto">
      <DtNotice v-if="page.error.value !== ''" intent="danger">
        {{ page.error.value }}
      </DtNotice>

      <DtNotice
        v-if="page.isEmbeddingMissing.value"
        intent="warning"
        icon="alert-triangle"
      >
        尚未为「知识库嵌入」分配模型，当前无法完成文档索引。
        请先完成模型配置再上传文档。
        <RouterLink
          v-if="canConfigureEmbedding"
          :to="{
            path: '/system/models',
            query: {
              purpose: EMBEDDING_PURPOSE,
              baseId: page.selectedId.value || undefined,
            },
          }"
          class="text-accent-on-surface underline"
        >
          配置知识库嵌入
        </RouterLink>
        <span v-else>请联系管理员分配「知识库嵌入」模型。</span>
        <DtButton
          size="sm"
          variant="ghost"
          intent="neutral"
          :loading="page.isLoading.value"
          @click="page.reload()"
        >
          重新检查
        </DtButton>
      </DtNotice>

      <PageWarning
        v-if="page.indexHint.value !== ''"
        title="知识库索引异常"
        :message="page.indexHint.value"
      />

      <DtResizableLayout
        class="min-h-0 flex-1 shrink-0"
        style="min-height: 36rem"
        :panes="[
          { id: 'bases', label: '知识库列表', size: 1, minSize: 220 },
          { id: 'detail', label: '知识库详情', size: 3, minSize: 320 },
        ]"
        :stack-at="1000"
        storage-key="dt.knowledge.layout"
      >
        <template #bases>
          <aside class="flex h-full min-h-0 min-w-0 flex-col">
            <KnowledgeBaseList
              :bases="page.bases.value"
              :selected-id="page.selectedId.value"
              :loading="page.isLoading.value"
              @select="page.select"
              @reload="page.reload"
              @create="openCreate"
            />
          </aside>
        </template>

        <template #detail>
          <section class="flex h-full min-h-0 min-w-0 flex-col gap-4">
            <template v-if="page.selected.value !== null">
              <KnowledgeBaseHeader
                :base="page.selected.value"
                :document-count="page.documentTotal.value"
                :refreshing="page.isRefreshing.value"
                :save-metadata="page.editMetadata"
                :can-edit-metadata="
                  page.capability.value?.supportsBaseMetadata === true
                "
                @refresh="page.refreshDocuments"
                @remove="dropBase(page.selected.value)"
              />

              <div
                v-if="page.upload.value !== null"
                class="flex items-center gap-3"
              >
                <span class="shrink-0 text-xs text-text-secondary">
                  正在上传 {{ page.upload.value.name }}
                </span>
                <DtProgress
                  class="min-w-0 flex-1"
                  size="sm"
                  show-label
                  :value="page.upload.value.ratio * 100"
                />
              </div>

              <DtResizableLayout
                class="min-h-0 flex-1"
                style="min-height: 32rem"
                :panes="[
                  { id: 'documents', label: '文档列表', size: 3, minSize: 300 },
                  { id: 'search', label: '检索试验台', size: 2, minSize: 240 },
                ]"
                :stack-at="900"
                storage-key="dt.knowledge.documents-layout"
              >
                <template #documents>
                  <KnowledgeDocumentTable
                    class="h-full min-h-0 flex-1"
                    :documents="page.documents.value"
                    :loading="page.isLoading.value"
                    :pagination="page.documentPagination.value"
                    :busy="isActionBusy"
                    @preview="preview"
                    @reparse="reparse"
                    @remove="removeDocument"
                    @update:page="page.setDocumentPage"
                    @update:size="page.setDocumentSize"
                  />
                </template>
                <template #search>
                  <KnowledgeSearchPanel
                    class="h-full min-h-0 flex-1"
                    :query="page.query.value"
                    :searched="page.searched.value"
                    :result="page.result.value"
                    :is-searching="page.isSearching.value"
                    :rerank="page.capability.value?.rerank ?? null"
                    @update:query="
                      (value: string) => (page.query.value = value)
                    "
                    @search="page.search"
                  />
                </template>
              </DtResizableLayout>
            </template>

            <DtCard v-else class="flex min-h-0 flex-1 flex-col justify-center">
              <KnowledgeMascot scene="library" class="mx-auto" />
              <DtEmpty
                icon="folder-open"
                title="选择一个知识库"
                hint="请从左侧选择知识库，或创建知识库后上传文档。"
              />
            </DtCard>
          </section>
        </template>
      </DtResizableLayout>
    </div>

    <KnowledgeBaseFormDialog
      v-model="isCreating"
      :is-busy="isSubmitting"
      :error="createError"
      @submit="createBase"
    />

    <KnowledgeDocumentPreview
      :model-value="previewing !== null"
      :document="previewing"
      @update:model-value="onPreviewOpen"
    />
    <KnowledgeSourcesDialog
      v-model="isSourcesOpen"
      :base="page.selected.value"
      :source-kinds="page.capability.value?.sourceKinds ?? []"
      @synced="page.refreshDocuments"
    />
  </AppShell>
</template>
