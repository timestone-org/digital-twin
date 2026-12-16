<script setup lang="ts">
/** @fileoverview 素材详情，包括原件预览、文件信息和维护操作。 */
import {
  DtButton,
  DtHelpTip,
  DtInput,
  DtModal,
  DtTag,
  DtIconButton,
  DtNotice,
  useConfirm,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import type { Asset, ModelEffect } from '@/api/assets'
import { formatDateTime } from '@/utils/datetime'
import { formatSize } from '@/utils/filesize'
import { assetFormat } from '../scripts/assetsView'
import AssetEffectList from './AssetEffectList.vue'
import AssetPreviewStage from './AssetPreviewStage.vue'
import AssetVariantList from './AssetVariantList.vue'
import AssetReplaceUpload from './AssetReplaceUpload.vue'

/** 显示名的长度上限。⚠ 与服务端 `AssetName` 的 128 同值，两边分叉就是「存不进去却不说为什么」。 */
const MAX_NAME_LEN = 128

const props = defineProps<{
  modelValue: boolean
  /** 正在看的素材；关着时为 null。 */
  asset: Asset | null
  /** 持 `asset:manage` 才给改名与删除。 */
  canManage: boolean
  /** 类型的中文标签，取服务端目录。 */
  kindLabel: string
  /** 重压请求在途。 */
  isRecompressing: boolean
  operationError?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  rename: [name: string]
  copy: []
  download: []
  remove: []
  recompress: []
  replaced: [asset: Asset]
  createEffect: []
  editEffect: [effect: ModelEffect]
}>()

const draft = ref('')
const previewEffect = ref<ModelEffect | null>(null)

const trimmed = computed(() => draft.value.trim())
const isDirty = computed(
  () => props.asset !== null && trimmed.value !== props.asset.name,
)
const nameError = computed(() => {
  if (trimmed.value === '') return '素材名称不能为空'
  return trimmed.value.length > MAX_NAME_LEN
    ? `不许超过 ${MAX_NAME_LEN} 个字`
    : ''
})
/** 改过、且改得合法，才有得存。 */
const canSave = computed(() => isDirty.value && nameError.value === '')

const confirm = useConfirm()

function close(): void {
  emit('update:modelValue', false)
}

/** 页脚「关闭」：遮罩与 Esc 由 DtModal 的 dirty 拦，这颗按钮得自己问。 */
async function closeFromFooter(): Promise<void> {
  if (isDirty.value) {
    const discard = await confirm.ask({
      title: '放弃改名',
      message: `名称「${trimmed.value}」尚未保存，关闭窗口将放弃本次修改。`,
      confirmText: '放弃并关闭',
      danger: true,
    })
    if (!discard) return
  }
  close()
}

function submit(): void {
  if (!canSave.value) return
  emit('rename', trimmed.value)
}

// 每次换素材或重新打开都把草稿拉回真值：留着上一个的名字，用户一按保存就会
// 把这个素材改成上一个的名字，而两边都不会报错
// ⚠ 多源写法逐项比较：压缩档轮询会换上同 id 的新对象，getter 返回新数组
// 会误触发、抹掉没存的新名字
watch(
  [() => props.modelValue, () => props.asset?.id],
  () => {
    draft.value = props.asset?.name ?? ''
    previewEffect.value = null
  },
  { immediate: true },
)
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :title="asset?.name ?? '素材详情'"
    width="62rem"
    :dirty="isDirty"
    @update:model-value="close"
  >
    <div v-if="asset" class="flex flex-col gap-4">
      <DtNotice v-if="operationError" intent="danger" role="alert">
        {{ operationError }}
      </DtNotice>
      <div class="dt-asset-detail">
        <AssetPreviewStage :asset="asset" :preview-effect="previewEffect" />
        <section class="dt-asset-detail__info">
          <header class="flex flex-wrap items-center gap-2">
            <h3 class="m-0 mr-auto text-base font-semibold">文件信息</h3>
            <DtTag>{{ kindLabel }}</DtTag>
            <DtTag mono>{{ assetFormat(asset) }}</DtTag>
          </header>
          <DtInput
            v-if="canManage"
            v-model="draft"
            label="显示名"
            :error="nameError"
            :maxlength="MAX_NAME_LEN"
            @enter="submit"
          />
          <dl class="dt-asset-detail__facts">
            <dt>大小</dt>
            <dd>{{ formatSize(asset.sizeBytes) }}</dd>
            <dt>上传</dt>
            <dd>
              {{ formatDateTime(asset.createdAt) }} · {{ asset.createdBy }}
            </dd>
            <dt>内容类型</dt>
            <dd>{{ asset.contentType }}</dd>
            <dt>引用</dt>
            <dd class="dt-asset-detail__token">{{ asset.ref }}</dd>
            <dt>
              校验和
              <DtHelpTip
                label="文件校验和说明"
                text="根据文件内容计算的摘要值，可用于核对文件内容是否发生变化。仅修改素材名称不会改变校验和。"
              />
            </dt>
            <dd class="dt-asset-detail__token">{{ asset.checksum }}</dd>
          </dl>
        </section>
      </div>

      <AssetVariantList
        v-if="asset.kind === 'model'"
        :variants="asset.variants"
        :original-bytes="asset.sizeBytes"
        :can-manage="canManage"
        :is-busy="isRecompressing"
        @recompress="emit('recompress')"
      />
      <AssetEffectList
        v-if="asset.kind === 'model'"
        :asset="asset"
        :can-manage="canManage"
        :preview-id="previewEffect?.id ?? null"
        @preview="previewEffect = $event"
        @create-effect="emit('createEffect')"
        @edit-effect="emit('editEffect', $event)"
      />
      <AssetReplaceUpload
        v-if="canManage && asset.kind === 'model'"
        :asset="asset"
        @replaced="emit('replaced', $event)"
      />
    </div>

    <template #footer>
      <DtIconButton
        v-if="canManage"
        class="mr-auto"
        variant="ghost"
        intent="danger"
        icon="trash"
        label="删除"
        @click="emit('remove')"
      />
      <DtButton
        variant="ghost"
        intent="neutral"
        icon="copy"
        @click="emit('copy')"
      >
        复制引用
      </DtButton>
      <DtButton
        variant="ghost"
        intent="neutral"
        icon="download"
        @click="emit('download')"
      >
        下载原件
      </DtButton>
      <DtButton
        v-if="isDirty"
        :disabled="!canSave"
        aria-label="保存名称"
        @click="submit"
      >
        保存名称
      </DtButton>
      <DtButton variant="outline" intent="neutral" @click="closeFromFooter">
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-asset-detail {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  align-items: start;
  gap: 16px;

  &__info {
    display: grid;
    gap: 12px;
  }

  &__facts {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    margin: 0;
    padding: 12px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
    gap: 8px 16px;
    font-size: var(--font-size-body);

    dt {
      color: var(--text-secondary);
    }

    dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
  }

  &__token {
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--font-size-caption);
    user-select: text;
  }

  @media (width < 900px) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
