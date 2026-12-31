<script setup lang="ts">
/** @fileoverview 图片配置控件，支持从素材库选择或输入图片地址与 CSS 背景值。 */
import { parseAssetRef } from '@dt/contracts'
import {
  imageSourceKind,
  isAssetRef,
  readText,
  resolveImageValue,
} from '@dt/modules'
import { DtButton, DtIcon, DtInput } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import AssetPickerDialog from '@/components/assets/AssetPickerDialog.vue'
import { getAsset } from '@/api/assets'
import { BizError } from '@/api/client'

import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const current = computed(() => readText(props.value))
const isRef = computed(() => isAssetRef(current.value))
const resolved = computed(() => resolveImageValue(current.value))
const kind = computed(() => imageSourceKind(resolved.value))
const placeholder = computed(
  () => props.field.placeholder ?? 'https://… 或 linear-gradient(…)',
)

const pickerOpen = ref(false)
const assetName = ref('')
const assetMissing = ref(false)
const assetLabel = computed(() =>
  assetName.value === '' ? current.value : assetName.value,
)

watch(
  current,
  (value) => {
    assetName.value = ''
    assetMissing.value = false
    const id = parseAssetRef(value)
    if (id === null) return
    const wanted = value
    void getAsset(id)
      .then((asset) => {
        if (current.value === wanted) assetName.value = asset.name
      })
      .catch((caught: unknown) => {
        if (current.value !== wanted) return
        assetMissing.value = caught instanceof BizError && caught.status === 404
      })
  },
  { immediate: true },
)

/**
 * 应用素材库选中的图片素材。
 * @param assetRef 素材引用标识
 * @param asset 选中素材的元数据
 */
function onPick(assetRef: string, asset: { name: string }): void {
  assetName.value = asset.name
  emit('update', assetRef, true)
}

/** 清除当前已选图片素材。 */
function clearAsset(): void {
  emit('update', '', true)
}
</script>

<template>
  <div class="flex items-center gap-2">
    <div
      class="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded border border-border-subtle bg-surface-sunken"
    >
      <div
        v-if="kind === 'css'"
        class="h-full w-full"
        :style="{ background: resolved }"
      />
      <img
        v-else-if="kind === 'url'"
        :src="resolved"
        alt=""
        class="h-full w-full object-contain"
      />
      <DtIcon v-else name="palette" :size="14" />
    </div>

    <div
      v-if="isRef"
      class="flex min-w-0 flex-1 items-center gap-1 rounded-sm border border-border-subtle px-2 py-1"
    >
      <span
        v-if="assetMissing"
        class="min-w-0 flex-1 truncate text-xs text-state-danger"
        :title="current"
      >
        素材已被删除，请重新选择
      </span>
      <span v-else class="min-w-0 flex-1 truncate text-xs" :title="assetLabel">
        {{ assetLabel }}
      </span>
      <DtButton
        variant="ghost"
        size="xs"
        icon="close"
        aria-label="清除素材"
        :disabled="disabled"
        @click="clearAsset"
      />
    </div>
    <DtInput
      v-else
      :id="controlId"
      class="min-w-0 flex-1"
      :model-value="current"
      size="sm"
      :disabled="disabled"
      :placeholder="placeholder"
      spellcheck="false"
      @update:model-value="emit('update', $event, true)"
    />

    <DtButton
      :id="isRef ? controlId : undefined"
      variant="soft"
      size="sm"
      icon="folder-open"
      aria-label="从素材库选择"
      :disabled="disabled"
      @click="pickerOpen = true"
    />

    <AssetPickerDialog
      v-model="pickerOpen"
      kind="image"
      title="选择图片"
      :current="isRef ? current : undefined"
      @pick="onPick"
    />
  </div>
</template>
