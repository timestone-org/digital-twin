<script setup lang="ts">
/** @fileoverview 素材选择弹窗组件，支持按类型浏览、搜索、分页与上传，选中后返回素材引用标识。 */
import type { AssetKind } from '@dt/contracts'
import { assetUrl, PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtEmpty,
  DtFilePicker,
  DtIcon,
  DtInput,
  DtModal,
  DtNotice,
  DtPageState,
  DtSpinner,
  DtTag,
} from '@dt/ui'
import { getActivePinia } from 'pinia'
import { computed, onUnmounted, ref, watch } from 'vue'

import type { Asset } from '@/api/assets'
import { ASSET_BASE_URL } from '@/config/app'
import { useAuthStore } from '@/stores/auth'
import { useAssetLibrary } from '@/features/assets/useAssetLibrary'
import { formatDay } from '@/utils/datetime'
import { formatSize } from '@/utils/filesize'

const props = defineProps<{
  modelValue: boolean
  /** 限制可选的素材类型。 */
  kind: AssetKind
  title?: string
  /** 当前已选中的素材引用标识，用于打开时预选。 */
  current?: string | undefined
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  pick: [ref: string, asset: Asset]
}>()

const SEARCH_DEBOUNCE_MS = 300 // 搜索防抖时长（毫秒）

const library = useAssetLibrary()
const selectedId = ref('')
const draftKeyword = ref('')
const canManage = computed(
  () =>
    getActivePinia() !== undefined &&
    useAuthStore().can([PERMISSION_CODES.assetManage]),
)
let debounce: ReturnType<typeof setTimeout> | null = null

/** 取消待执行的搜索防抖任务。 */
function stopDebounce(): void {
  if (debounce !== null) clearTimeout(debounce)
  debounce = null
}

/**
 * 更新搜索关键词并防抖触发素材检索。
 * @param text 用户输入的关键词
 */
function typeKeyword(text: string): void {
  draftKeyword.value = text
  stopDebounce()
  debounce = setTimeout(() => {
    debounce = null
    void library.search(text)
  }, SEARCH_DEBOUNCE_MS)
}

onUnmounted(stopDebounce)
const dialogTitle = computed(() => props.title ?? '选择素材')

const accept = computed(() => library.spec.value?.contentTypes.join(',') ?? '')
const maxLabel = computed(() => {
  const bytes = library.spec.value?.maxBytes ?? 0
  return bytes === 0 ? '' : `单个文件最大 ${formatSize(bytes)}`
})

const listError = computed(() => {
  const failure = library.listFailure.value
  return failure?.mode === 'reset' ? failure.message : null
})
const uploadError = computed(() => {
  const latest = library.uploads.value.at(-1)
  return latest?.status === 'failed' ? latest.error : ''
})
const selected = computed<Asset | null>(() =>
  listError.value === null
    ? (library.assets.value.find((item) => item.id === selectedId.value) ??
      null)
    : null,
)

/** 中止未完成的上传并关闭弹窗。 */
function close(): void {
  library.abort()
  emit('update:modelValue', false)
}

/** 确认选用当前高亮素材并关闭弹窗。 */
function pickSelected(): void {
  const asset = selected.value
  if (asset === null) return
  emit('pick', asset.ref, asset)
  close()
}

const brokenThumbs = ref<ReadonlySet<string>>(new Set())

/**
 * 获取素材列表行的缩略图地址；模型或加载失败的素材返回空串。
 * @param asset 素材条目
 */
function thumbOf(asset: Asset): string {
  return asset.kind === 'model' || brokenThumbs.value.has(asset.id)
    ? ''
    : assetUrl(ASSET_BASE_URL, asset.kind, asset.ref)
}

/**
 * 将加载失败的素材标记为缩略图不可用。
 * @param id 素材标识
 */
function markBroken(id: string): void {
  brokenThumbs.value = new Set([...brokenThumbs.value, id])
}

/**
 * 立即选中并确认指定素材。
 * @param asset 目标素材条目
 */
function pickNow(asset: Asset): void {
  selectedId.value = asset.id
  pickSelected()
}

/**
 * 上传选中的首个素材文件并在成功后自动选中。
 * @param files 用户选择的文件列表
 */
async function onFiles(files: File[]): Promise<void> {
  const file = files[0]
  if (file === undefined) return
  const [saved] = await library.upload(props.kind, [file])
  if (saved !== undefined) selectedId.value = saved.id
}

/** 在列表就绪且未手动选择时预选当前引用对应的素材。 */
function preselect(): void {
  if (
    !props.modelValue ||
    library.isLoading.value ||
    library.listFailure.value !== null ||
    selectedId.value !== '' ||
    props.current === undefined
  )
    return
  const found = library.assets.value.find((item) => item.ref === props.current)
  if (found !== undefined) selectedId.value = found.id
}

/** 重试原列表请求并恢复当前引用的预选。 */
async function retryList(): Promise<void> {
  await library.retry()
  preselect()
}

watch(
  () => [props.modelValue, props.kind] as const,
  ([open, kind]) => {
    if (!open) return
    selectedId.value = ''
    draftKeyword.value = ''
    brokenThumbs.value = new Set()
    library.clearFinishedUploads()
    stopDebounce()
    library.keyword.value = ''
    void library.reload(kind).then(preselect)
  },
  { immediate: true },
)
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :title="dialogTitle"
    :description="maxLabel"
    width="46rem"
    @update:model-value="close"
  >
    <div class="dt-assets">
      <div class="dt-assets__bar">
        <DtInput
          :model-value="draftKeyword"
          type="search"
          size="sm"
          class="flex-1"
          placeholder="按名称搜索"
          aria-label="按名称搜索素材"
          @update:model-value="typeKeyword"
        />
        <DtFilePicker
          v-if="canManage"
          :accept="accept"
          :disabled="library.isUploading.value"
          label="上传素材"
          size="sm"
          @select="onFiles"
        />
        <DtSpinner v-if="library.isUploading.value" />
        <span v-if="library.isUploading.value" class="dt-assets__hint">
          上传中，关闭窗口会中止
        </span>
      </div>

      <DtNotice v-if="library.error.value !== ''" intent="danger">
        {{ library.error.value }}
      </DtNotice>
      <DtNotice v-if="uploadError !== ''" intent="danger">
        上传失败：{{ uploadError }}
      </DtNotice>

      <div v-if="library.isLoading.value" class="dt-assets__center">
        <DtSpinner />
      </div>
      <DtPageState
        v-else-if="listError !== null"
        :error="listError"
        :empty="false"
        @retry="retryList"
      />
      <DtEmpty
        v-else-if="
          library.assets.value.length === 0 && library.keyword.value !== ''
        "
        icon="search"
        title="未找到匹配素材"
        hint="请调整搜索关键词。"
      />
      <DtEmpty
        v-else-if="library.assets.value.length === 0"
        icon="image"
        title="暂无素材"
        hint="点击「上传素材」添加文件。"
      />
      <ul v-else class="dt-assets__list">
        <li v-for="asset in library.assets.value" :key="asset.id">
          <button
            type="button"
            class="dt-assets__item"
            :class="{ 'is-active': asset.id === selectedId }"
            :aria-current="asset.id === selectedId ? 'true' : undefined"
            @click="selectedId = asset.id"
            @dblclick="pickNow(asset)"
          >
            <span class="dt-assets__thumb">
              <img
                v-if="thumbOf(asset) !== ''"
                :src="thumbOf(asset)"
                alt=""
                loading="lazy"
                @error="markBroken(asset.id)"
              />
              <DtIcon
                v-else
                :name="asset.kind === 'model' ? 'layers' : 'alert-circle'"
                :size="14"
              />
            </span>
            <span class="dt-assets__name" :title="asset.name">{{
              asset.name
            }}</span>
            <DtTag
              v-if="asset.kind === 'model' && (asset.effectCount ?? 0) > 0"
              size="sm"
              intent="info"
              class="shrink-0"
            >
              含 {{ asset.effectCount }} 套特效
            </DtTag>
            <span class="dt-assets__meta">
              {{ formatSize(asset.sizeBytes) }} ·
              {{ formatDay(asset.createdAt) }}
            </span>
          </button>
        </li>
      </ul>
      <DtNotice
        v-if="library.listFailure.value?.mode === 'append'"
        intent="danger"
      >
        {{ library.listFailure.value.message }}
        <DtButton size="sm" variant="ghost" intent="neutral" @click="retryList"
          >重试</DtButton
        >
      </DtNotice>
      <div
        v-else-if="library.hasMore.value && listError === null"
        class="dt-assets__more"
      >
        <DtButton
          size="sm"
          variant="ghost"
          :disabled="library.isLoading.value"
          @click="library.loadMore()"
        >
          加载更多
        </DtButton>
      </div>
    </div>

    <template #footer>
      <DtButton variant="ghost" intent="neutral" @click="close">取消</DtButton>
      <DtButton :disabled="selected === null" @click="pickSelected"
        >选用</DtButton
      >
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-assets {
  display: flex;
  min-height: 18rem;
  flex-direction: column;
  gap: 12px;

  &__bar {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  &__hint {
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }

  &__more {
    display: flex;
    justify-content: center;
  }

  &__center {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;
  }

  &__list {
    display: flex;
    max-height: 24rem;
    flex-direction: column;
    padding: 0;
    margin: 0;
    gap: 4px;
    list-style: none;
    overflow-y: auto;

    li {
      display: flex;
      align-items: center;
      gap: 4px;
    }
  }

  &__item {
    display: flex;
    min-width: 0;
    flex: 1;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
    gap: 12px;
    text-align: left;

    &:hover {
      border-color: var(--border-hover);
    }

    &.is-active {
      border-color: var(--accent-primary);
      background: rgba(var(--accent-primary-rgb), 0.08);
    }
  }

  &__thumb {
    display: inline-flex;
    width: 2rem;
    height: 2rem;
    flex: none;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
    color: var(--text-disabled);
    overflow: hidden;

    img {
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
  }

  &__name {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__meta {
    flex: none;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }
}
</style>
