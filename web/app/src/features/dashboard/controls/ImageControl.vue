<script setup lang="ts">
/**
 * @fileoverview `type: 'image'` 的控件：从素材库挑一张，或手填图片 URL / CSS background 值。
 *
 * ⚠ 挑素材落库的是 `asset:<uuid>` 引用不是 URL：URL 换一次部署 / 换一个桶就 404，
 * 而存量配置里那条链接没有任何一处会报错，表现只是那张屏上的图不见了（ADR-0015 四）。
 * ⚠ 预览按来源分三条路画（素材引用先摊成地址，判别在 `@dt/modules`），塞错了看着就像素材坏了。
 */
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
/** 预览与画布看同一个摊平结果：两处各摊各的必然有一处对不上。 */
const resolved = computed(() => resolveImageValue(current.value))
const kind = computed(() => imageSourceKind(resolved.value))
const placeholder = computed(
  () => props.field.placeholder ?? 'https://… 或 linear-gradient(…)',
)

const pickerOpen = ref(false)
/** 素材显示名，纯展示；落库的只有引用。取不到名字就退回引用串本身。 */
const assetName = ref('')
/** 后端明说这个素材没了（404）；网络抖动不算，那只是暂时问不到名字。 */
const assetMissing = ref(false)
const assetLabel = computed(() =>
  assetName.value === '' ? current.value : assetName.value,
)

/**
 * 引用换了就去问一次名字。
 * ⚠ 失败多半只是没有名字，界面退回显示引用串本身；只有 404 才说「已被删除」。
 */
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
        // 迟到的响应不许盖新值：连点两次素材时，先发的那条可能后到
        if (current.value === wanted) assetName.value = asset.name
      })
      .catch((caught: unknown) => {
        if (current.value !== wanted) return
        assetMissing.value = caught instanceof BizError && caught.status === 404
      })
  },
  { immediate: true },
)

function onPick(assetRef: string, asset: { name: string }): void {
  assetName.value = asset.name
  emit('update', assetRef, true)
}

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

    <!-- 挑过素材就不再摆输入框：那一格里是 `asset:<uuid>`，摆出来只会诱人手改成 URL -->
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
