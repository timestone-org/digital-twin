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

const MAX_NAME_LEN = 128 // 显示名最大长度

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    /** 当前查看的素材；关闭时为 null。 */
    asset: Asset | null
    /** 是否允许改名与删除。 */
    canManage: boolean
    /** 素材类型的中文标签。 */
    kindLabel: string
    /** 是否正在执行重新压缩。 */
    isRecompressing: boolean
    /** 是否正在保存素材名称。 */
    isRenaming?: boolean
    /** 是否正在删除素材。 */
    isRemoving?: boolean
    operationError?: string
  }>(),
  {
    isRenaming: false,
    isRemoving: false,
  },
)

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
  effectsChanged: []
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
const isMutating = computed(() => props.isRenaming || props.isRemoving)
/** 名称已修改、校验通过且无在途写操作时允许保存。 */
const canSave = computed(
  () => isDirty.value && nameError.value === '' && !isMutating.value,
)

const confirm = useConfirm()

/** 关闭素材详情窗口。 */
function close(): void {
  emit('update:modelValue', false)
}

/** 从页脚关闭窗口，存在未保存名称时先确认放弃。 */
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

/** 提交修改后的素材名称。 */
function submit(): void {
  if (!canSave.value) return
  emit('rename', trimmed.value)
}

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
            :disabled="isMutating"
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
        @effects-changed="emit('effectsChanged')"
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
        :disabled="isMutating"
        :loading="Boolean(isRemoving)"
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
        :loading="Boolean(isRenaming)"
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
