<script setup lang="ts">
/** @fileoverview 素材上传窗口：按类型预检文件，并展示每项入库结果。 */
import type { DtSegmentedOption } from '@dt/contracts'
import {
  DtButton,
  DtFilePicker,
  DtIcon,
  DtModal,
  DtNotice,
  DtSegmented,
  useConfirm,
} from '@dt/ui'
import { computed, onScopeDispose, ref, watch } from 'vue'

import type { AssetKindSpec } from '@/api/assets'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { isRunningUpload, type UploadJob } from '@/features/assets/assetUploads'
import { formatSize } from '@/utils/filesize'
import {
  canImportGltf,
  exceedsGltfPackagingLimit,
  prepareAssetUploads,
  selectedAssetFolder,
  selectedAssetPath,
  stageAssetFile,
  uploadAccept,
  uploadFormats,
  type StagedAssetFile,
} from '../scripts/assetUploadSelection'
import AssetUploadPanel from './AssetUploadPanel.vue'

const props = defineProps<{
  modelValue: boolean
  kindLabel: string
  kind?: string | undefined
  kindOptions?: readonly DtSegmentedOption[] | undefined
  spec: AssetKindSpec | null
  jobs: readonly UploadJob[]
  finished: number
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  'select-kind': [kind: string]
  upload: [files: File[]]
  cancel: []
  clear: []
}>()

let nextId = 0
const staged = ref<readonly StagedAssetFile[]>([])
const dragDepth = ref(0)
const preparing = ref(false)
const preparationError = ref('')
const importSummary = ref('')
const confirm = useConfirm()
const raced = useRacedFetch()
const uploading = computed(() => props.jobs.some(isRunningUpload))
const canChoose = computed(
  () => !uploading.value && !preparing.value && props.spec !== null,
)
const allowFolder = computed(() => canImportGltf(props.spec))
const accept = computed(() => uploadAccept(props.spec))
const formatLabel = computed(() => uploadFormats(props.spec))
const hasOversizedGltf = computed(() =>
  staged.value.some(exceedsGltfPackagingLimit),
)
const standalone = computed(() => {
  const [entry] = staged.value
  return staged.value.length === 1 &&
    entry !== undefined &&
    !entry.source.webkitRelativePath &&
    exceedsGltfPackagingLimit(entry)
    ? entry
    : null
})
const eligible = computed(() =>
  hasOversizedGltf.value
    ? []
    : staged.value.filter(
        (item) => item.role !== 'dependency' && item.error === '',
      ),
)
const rejected = computed(
  () => staged.value.filter((item) => item.error || item.importError).length,
)
const needsSource = computed(
  () =>
    !hasOversizedGltf.value &&
    eligible.value.length === 0 &&
    staged.value.some((item) => item.role === 'dependency'),
)

/**
 * 将选中的文件加入待上传列表。
 * @param files 选中的文件列表
 */
function stage(files: File[]): void {
  const spec = props.spec
  if (!canChoose.value || spec === null) return
  importSummary.value = ''
  const folders = new Set(files.map(selectedAssetFolder))
  folders.delete(undefined)
  staged.value = [
    ...staged.value.filter(
      (item) => !folders.has(selectedAssetFolder(item.source)),
    ),
    ...files.map((file) => stageAssetFile(file, spec, ++nextId)),
  ]
}

/**
 * 处理文件拖放并加入待上传列表。
 * @param event 拖放事件
 */
function drop(event: DragEvent): void {
  dragDepth.value = 0
  stage(Array.from(event.dataTransfer?.files ?? []))
}

/**
 * 处理文件拖入预览区时的计数。
 * @param event 拖入事件
 */
function enter(event: DragEvent): void {
  if (event.dataTransfer?.types.includes('Files') === true) dragDepth.value += 1
}

/** 处理文件离开预览区时的计数。 */
function leave(): void {
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}

/**
 * 从待上传列表中移除指定文件。
 * @param id 待移除文件的条目标识
 */
function removeStaged(id: number): void {
  staged.value = staged.value.filter((row) => row.id !== id)
}

/** 预处理待上传文件并提交上传。 */
async function submit(): Promise<void> {
  const spec = props.spec
  if (!canChoose.value || eligible.value.length === 0 || spec === null) return
  const entries = staged.value
  preparing.value = true
  preparationError.value = ''
  importSummary.value = ''
  await raced.run(
    (signal) => prepareAssetUploads(entries, spec.maxBytes, signal),
    {
      ok: (batch) => {
        staged.value = batch.remaining
        if (batch.imported > 0) {
          importSummary.value = `已打包 ${batch.imported} 个 GLB，包含 ${batch.buffers} 个缓冲文件与 ${batch.images} 张贴图。`
        }
        if (batch.files.length > 0) emit('upload', batch.files)
      },
      fail: (error) => {
        preparationError.value =
          error instanceof Error ? error.message : '无法准备上传，请检查文件。'
      },
      settled: () => (preparing.value = false),
    },
  )
}

/** 确认后按独立文件直接上传超限 glTF 模型。 */
async function uploadStandalone(): Promise<void> {
  const entry = standalone.value
  if (!canChoose.value || entry === null) return
  const accepted = await confirm.ask({
    title: '确认模型可独立读取？',
    message: '请确认 glTF 文件不依赖外部缓冲文件或贴图。确认后将按原文件上传。',
    confirmText: '确认并上传',
  })
  if (!accepted || !canChoose.value || standalone.value !== entry) return
  staged.value = []
  emit('upload', [entry.file])
}

/** 取消正在进行的上传预处理。 */
function stopPreparation(): void {
  raced.cancel()
  preparing.value = false
}

/** 关闭上传窗口，存在待上传文件时先确认放弃。 */
async function close(): Promise<void> {
  if (preparing.value) stopPreparation()
  if (staged.value.length > 0) {
    const discard = await confirm.ask({
      title: '清空待上传文件？',
      message: '关闭窗口会清空未进入上传队列的文件选择。',
      confirmText: '清空并关闭',
      cancelText: '继续编辑',
    })
    if (!discard) return
  }
  emit('update:modelValue', false)
}

watch([() => props.modelValue, () => props.spec?.kind], () => {
  stopPreparation()
  staged.value = []
  dragDepth.value = 0
  preparationError.value = ''
  importSummary.value = ''
})

onScopeDispose(stopPreparation)
</script>

<template>
  <DtModal
    :model-value="modelValue"
    title="上传素材"
    :description="`添加到${kindLabel}`"
    width="42rem"
    :close-on-backdrop="false"
    @update:model-value="close"
  >
    <div class="dt-asset-upload" @dragover.prevent @drop.prevent>
      <div
        v-if="
          !uploading &&
          !preparing &&
          kind &&
          kindOptions &&
          kindOptions.length > 1
        "
        class="flex flex-wrap items-center justify-between gap-2"
        data-test="asset-upload-kind-switcher"
      >
        <span class="text-xs text-text-secondary">上传分类</span>
        <DtSegmented
          :model-value="kind"
          :options="kindOptions"
          size="sm"
          aria-label="选择上传素材分类"
          @update:model-value="emit('select-kind', $event)"
        />
      </div>
      <div
        v-if="!uploading && spec"
        class="dt-asset-upload__drop"
        :class="{ 'is-dragging': dragDepth > 0 }"
        @dragenter="enter"
        @dragleave="leave"
        @drop.prevent="drop"
      >
        <span class="dt-asset-upload__icon" aria-hidden="true">
          <DtIcon name="upload" :size="24" />
        </span>
        <div class="dt-asset-upload__instructions">
          <p>拖放文件到这里，或选择本地文件</p>
          <p class="dt-asset-upload__muted">
            {{ formatLabel }} · 单个文件最大 {{ formatSize(spec.maxBytes) }}
          </p>
          <p v-if="allowFolder" class="dt-asset-upload__muted">
            可一起选择 .gltf
            和同目录的依赖。依赖位于子目录时，请选择整个模型文件夹。
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <DtFilePicker
            :accept="accept"
            multiple
            label="选择文件"
            :disabled="preparing"
            @select="stage"
          />
          <DtFilePicker
            v-if="allowFolder"
            directory
            label="选择模型文件夹"
            :disabled="preparing"
            @select="stage"
          />
        </div>
      </div>
      <DtNotice v-else-if="!spec" intent="info">
        暂未获取此类型的上传要求，请关闭窗口并刷新素材库后重试。
      </DtNotice>
      <DtNotice v-if="preparing" intent="info" role="status">
        正在检查模型依赖，齐备后会打包为 GLB。
      </DtNotice>
      <DtNotice v-if="preparationError" intent="danger" role="alert">
        {{ preparationError }}
      </DtNotice>
      <DtNotice v-if="importSummary" intent="success" role="status">
        {{ importSummary }}
      </DtNotice>

      <section v-if="staged.length > 0" aria-label="待上传文件">
        <p class="dt-asset-upload__selection" role="status">
          已选择 {{ staged.length }} 个文件
          <template v-if="rejected > 0">，{{ rejected }} 个待处理</template>
        </p>
        <p v-if="needsSource" class="dt-asset-upload__muted">
          请选择这些依赖对应的 .gltf 模型文件。
        </p>
        <ul class="dt-asset-upload__list">
          <li v-for="item in staged" :key="item.id">
            <strong :title="selectedAssetPath(item.source)">{{
              item.source.name
            }}</strong>
            <span class="dt-asset-upload__muted">
              <template v-if="item.role === 'dependency'">模型依赖 · </template>
              {{ formatSize(item.source.size) }}
            </span>
            <DtButton
              size="sm"
              variant="ghost"
              intent="neutral"
              icon="close"
              :disabled="preparing"
              :aria-label="`移除 ${item.source.name}`"
              @click="removeStaged(item.id)"
            />
            <span
              v-if="item.error || item.importError"
              class="dt-asset-upload__error"
              >{{ item.error || item.importError }}</span
            >
          </li>
        </ul>
      </section>

      <AssetUploadPanel
        :jobs="jobs"
        :finished="finished"
        @cancel="emit('cancel')"
        @clear="emit('clear')"
      />
    </div>

    <template #footer>
      <span
        v-if="eligible.length > 0 && canChoose"
        class="dt-asset-upload__footer-note"
      >
        待上传 {{ eligible.length }} 个素材
      </span>
      <DtButton variant="outline" intent="neutral" @click="close">
        {{ uploading ? '收起' : '关闭' }}
      </DtButton>
      <DtButton
        v-if="standalone"
        :disabled="!canChoose"
        @click="uploadStandalone"
      >
        按独立 glTF 上传
      </DtButton>
      <DtButton
        v-else
        :disabled="!canChoose || eligible.length === 0"
        :loading="preparing"
        @click="submit"
      >
        开始上传
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-asset-upload {
  display: flex;
  flex-direction: column;
  gap: 16px;

  &__drop {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    padding: 22px 18px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
    gap: 12px;

    &.is-dragging {
      border-color: var(--accent-primary);
      background: rgba(var(--accent-primary-rgb), 0.12);
    }
  }

  &__icon {
    display: grid;
    width: 48px;
    height: 48px;
    flex: none;
    place-items: center;
    border-radius: var(--radius-md);
    background: rgba(var(--accent-primary-rgb), 0.12);
    color: var(--accent-primary);
  }

  &__instructions {
    flex: 1 1 15rem;

    p {
      margin: 0;
    }
  }

  &__muted,
  &__footer-note {
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }

  &__footer-note {
    margin-inline-end: auto;
  }

  &__selection {
    margin: 0 0 6px;
    color: var(--text-secondary);
  }

  &__list {
    display: grid;
    max-height: 12rem;
    padding: 0;
    margin: 0;
    gap: 6px;
    list-style: none;
    overflow-y: auto;

    li {
      display: grid;
      align-items: center;
      padding: 6px 8px 6px 12px;
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-sm);
      grid-template-columns: minmax(0, 1fr) auto auto;
      gap: 2px 8px;
    }

    strong {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
  }

  &__error {
    grid-column: 1 / -1;
    color: var(--state-danger-on-surface);
    font-size: var(--ctl-hint-fs-md);
    overflow-wrap: anywhere;
  }
}
</style>
