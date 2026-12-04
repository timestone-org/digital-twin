<script setup lang="ts">
/** @fileoverview 素材上传窗口：按类型预检文件，并展示每项入库结果。 */
import {
  DtButton,
  DtFilePicker,
  DtIcon,
  DtModal,
  DtNotice,
  useConfirm,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { contentTypeOf, type AssetKindSpec } from '@/api/assets'
import { isRunningUpload, type UploadJob } from '@/features/assets/assetUploads'
import { formatSize } from '@/utils/filesize'
import AssetUploadPanel from './AssetUploadPanel.vue'

const props = defineProps<{
  modelValue: boolean
  kindLabel: string
  spec: AssetKindSpec | null
  jobs: readonly UploadJob[]
  finished: number
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  upload: [files: File[]]
  cancel: []
  clear: []
}>()

const EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'model/gltf-binary': ['.glb'],
  'model/gltf+json': ['.gltf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/svg+xml': ['.svg'],
}
const BINARY_TYPE = 'application/octet-stream'

interface StagedFile {
  id: number
  file: File
  error: string
}

let nextId = 0
const staged = ref<readonly StagedFile[]>([])
const dragDepth = ref(0)
const confirm = useConfirm()
const busy = computed(() => props.jobs.some(isRunningUpload))
const canChoose = computed(() => !busy.value && props.spec !== null)
const specificMimeTypes = computed(
  () => props.spec?.contentTypes.filter((type) => type !== BINARY_TYPE) ?? [],
)
const extensions = computed(() =>
  specificMimeTypes.value.flatMap((type) => EXTENSIONS[type] ?? []),
)
const accept = computed(() =>
  [...extensions.value, ...specificMimeTypes.value].join(','),
)
const formatLabel = computed(() =>
  specificMimeTypes.value
    .flatMap((type) => EXTENSIONS[type] ?? [type])
    .join('、'),
)
const eligible = computed(() =>
  staged.value.filter((item) => item.error === ''),
)
const rejected = computed(() => staged.value.length - eligible.value.length)

/** 补齐浏览器未识别的类型，字节仍由服务端校验。 */
function withKnownContentType(file: File, spec: AssetKindSpec): File {
  const supplied = contentTypeOf(file)
  const name = file.name.toLowerCase()
  const inferred = spec.contentTypes.find((type) =>
    EXTENSIONS[type]?.some((extension) => name.endsWith(extension)),
  )
  const isGeneric =
    supplied === BINARY_TYPE ||
    (supplied === 'application/json' && inferred === 'model/gltf+json')
  if (!isGeneric || inferred === undefined) return file
  return new File([file], file.name, {
    type: inferred,
    lastModified: file.lastModified,
  })
}

/** 按服务端目录检查可在上传前确认的条件。 */
function preflight(file: File, spec: AssetKindSpec): string {
  if (file.size === 0) return '文件为空，请重新导出后选择。'
  if (file.size > spec.maxBytes) {
    return `超过单个文件上限 ${formatSize(spec.maxBytes)}。`
  }
  if (!spec.contentTypes.includes(contentTypeOf(file))) {
    return `文件格式无法识别或不受支持，请选择 ${formatLabel.value} 文件。`
  }
  return ''
}

function stage(files: File[]): void {
  const spec = props.spec
  if (!canChoose.value || spec === null) return
  staged.value = [
    ...staged.value,
    ...files.map((file) => {
      const prepared = withKnownContentType(file, spec)
      return { id: ++nextId, file: prepared, error: preflight(prepared, spec) }
    }),
  ]
}

function drop(event: DragEvent): void {
  dragDepth.value = 0
  stage(Array.from(event.dataTransfer?.files ?? []))
}

function enter(event: DragEvent): void {
  if (event.dataTransfer?.types.includes('Files') === true) dragDepth.value += 1
}

function leave(): void {
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}

function removeStaged(id: number): void {
  staged.value = staged.value.filter((row) => row.id !== id)
}

function submit(): void {
  if (!canChoose.value || eligible.value.length === 0) return
  const files = eligible.value.map((item) => item.file)
  staged.value = staged.value.filter((item) => item.error !== '')
  emit('upload', files)
}

async function close(): Promise<void> {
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
  staged.value = []
  dragDepth.value = 0
})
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
        v-if="!busy && spec"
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
          <p v-if="spec.kind === 'model'" class="dt-asset-upload__muted">
            带独立贴图或缓冲文件的模型，建议打包为 GLB 后上传。
          </p>
        </div>
        <DtFilePicker
          :accept="accept"
          multiple
          label="选择文件"
          @select="stage"
        />
      </div>
      <DtNotice v-else-if="!spec" intent="info">
        暂未获取此类型的上传要求，请关闭窗口并刷新素材库后重试。
      </DtNotice>

      <section v-if="staged.length > 0" aria-label="待上传文件">
        <p class="dt-asset-upload__selection" role="status">
          已选择 {{ staged.length }} 个文件
          <template v-if="rejected > 0">，{{ rejected }} 个需重新选择</template>
        </p>
        <ul class="dt-asset-upload__list">
          <li v-for="item in staged" :key="item.id">
            <strong>{{ item.file.name }}</strong>
            <span class="dt-asset-upload__muted">{{
              formatSize(item.file.size)
            }}</span>
            <DtButton
              size="sm"
              variant="ghost"
              intent="neutral"
              icon="close"
              :aria-label="`移除 ${item.file.name}`"
              @click="removeStaged(item.id)"
            />
            <span v-if="item.error" class="dt-asset-upload__error">{{
              item.error
            }}</span>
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
        v-if="eligible.length > 0 && !busy"
        class="dt-asset-upload__footer-note"
      >
        可上传 {{ eligible.length }} 个文件
      </span>
      <DtButton variant="outline" intent="neutral" @click="close">
        {{ busy ? '收起' : '关闭' }}
      </DtButton>
      <DtButton :disabled="!canChoose || eligible.length === 0" @click="submit">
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
