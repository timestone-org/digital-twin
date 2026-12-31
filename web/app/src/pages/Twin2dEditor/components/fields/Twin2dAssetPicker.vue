<script setup lang="ts">
/** @fileoverview 按 2D 图标或底图类型选择素材，预览和名称只作回显。 */
import { assetUrl, parseAssetRef } from '@dt/contracts'
import { DtButton } from '@dt/ui'
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'

import { getAsset, type Asset } from '@/api/assets'
import AssetPickerDialog from '@/components/assets/AssetPickerDialog.vue'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { ASSET_BASE_URL } from '@/config/app'

const props = defineProps<{
  current: string
  kind: 'icon' | 'image'
}>()
const emit = defineEmits<{ pick: [reference: string] }>()

const open = ref(false)
const asset = shallowRef<Asset | null>(null)
const unavailable = ref(false)
const broken = ref(false)
const raced = useRacedFetch()
const currentId = computed(() => parseAssetRef(props.current))
const currentAsset = computed(() =>
  asset.value?.id === currentId.value ? asset.value : null,
)
const label = computed(() => (props.kind === 'icon' ? '图标' : '底图'))
const wrongKind = computed(
  () => currentAsset.value !== null && currentAsset.value.kind !== props.kind,
)
const preview = computed(() =>
  currentAsset.value === null || wrongKind.value || broken.value
    ? ''
    : assetUrl(ASSET_BASE_URL, props.kind, currentAsset.value.ref),
)

watch(
  currentId,
  (id) => {
    raced.cancel()
    broken.value = false
    unavailable.value = false
    if (asset.value?.id === id) return
    asset.value = null
    if (id === null) return
    void raced.run((signal) => getAsset(id, signal), {
      ok: (found) => {
        asset.value = found
      },
      fail: () => {
        unavailable.value = true
      },
      settled: () => undefined,
    })
  },
  { immediate: true },
)
onUnmounted(raced.cancel)

/**
 * 提交所选素材引用并更新预览信息。
 * @param reference 素材引用标识
 * @param selected 选中的素材对象
 */
function pick(reference: string, selected: Asset): void {
  if (!open.value || selected.kind !== props.kind) return
  asset.value = selected
  broken.value = false
  unavailable.value = false
  open.value = false
  emit('pick', reference)
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-2">
    <DtButton
      variant="soft"
      size="sm"
      icon="folder-open"
      :aria-label="`从素材库选择${label}`"
      @click="open = true"
      >从库中选择{{ label }}</DtButton
    >
    <div v-if="currentId" class="flex min-w-0 items-center gap-2 text-xs">
      <img
        v-if="preview"
        :src="preview"
        alt=""
        class="h-8 w-8 shrink-0 rounded border border-border-subtle object-contain"
        @error="broken = true"
      />
      <span v-if="wrongKind" class="text-state-warning">
        此引用的分类不匹配，请选择{{ kind === 'icon' ? '图标' : '图片' }}素材。
      </span>
      <span v-else-if="unavailable" class="text-text-secondary">
        素材信息暂不可用。
      </span>
      <span
        v-else-if="currentAsset"
        class="break-all"
        :title="currentAsset.name"
      >
        {{ currentAsset.name }}<template v-if="broken">（预览不可用）</template>
      </span>
      <span v-else class="text-text-secondary" role="status"
        >正在读取素材名称…</span
      >
    </div>
    <AssetPickerDialog
      v-if="open"
      v-model="open"
      :kind="kind"
      :title="`选择${label}素材`"
      :current="currentId === null ? undefined : current"
      @pick="pick"
    />
  </div>
</template>
