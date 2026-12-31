<script setup lang="ts">
/** @fileoverview 模型压缩精度版本选择器，用于切换原件与派生精度档位并提示版本状态。 */
import { MODEL_VARIANTS } from '@dt/contracts'
import type { ModelVariant } from '@dt/contracts'
import { DtNotice, DtSelect, DtSpinner } from '@dt/ui'
import type { DtSelectOption } from '@dt/contracts'
import { computed, ref, watch } from 'vue'

import { getAsset } from '@/api/assets'
import type { Asset, AssetVariant } from '@/api/assets'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { formatSize } from '@/utils/filesize'

const props = defineProps<{
  /** 模型素材引用，空串表示未选择模型。 */
  assetRef: string
  modelValue: ModelVariant
}>()

const emit = defineEmits<{ 'update:modelValue': [ModelVariant] }>()

const asset = ref<Asset | null>(null)
const isLoading = ref(false)
const error = ref('')
const raced = useRacedFetch()

/** 各派生精度档位映射表。 */
const byName = computed<Map<string, AssetVariant>>(
  () => new Map((asset.value?.variants ?? []).map((one) => [one.variant, one])),
)

/**
 * 生成指定精度档位的下拉展示文案。
 * @param name 精度档位标识
 */
function labelOf(name: ModelVariant): string {
  if (name === 'original') {
    const bytes = asset.value?.sizeBytes ?? 0
    return bytes === 0 ? '原件' : `原件 · ${formatSize(bytes)}`
  }
  const row = byName.value.get(name)
  if (row === undefined) return name
  if (row.status !== 'ready') {
    return `${row.label} · ${row.status === 'pending' ? '压缩中' : '压缩失败'}`
  }
  return `${row.label} · ${formatSize(row.sizeBytes ?? 0)}`
}

const options = computed<DtSelectOption[]>(() =>
  MODEL_VARIANTS.map((name) => ({
    value: name,
    label: labelOf(name),
    disabled: name !== 'original' && byName.value.get(name)?.status !== 'ready',
  })),
)

/** 当前所选精度档位的不可用警告文案。 */
const staleWarning = computed(() => {
  if (props.modelValue === 'original' || asset.value === null) return ''
  const row = byName.value.get(props.modelValue)
  if (row === undefined || row.status === 'ready') return ''
  return row.status === 'pending'
    ? '所选精度版本正在压缩，完成前使用原始模型。'
    : `所选精度版本压缩失败，将使用原始模型。原因：${row.error}`
})

/**
 * 切换选中的模型精度档位。
 * @param next 选中的精度档位标识
 */
function onPick(next: string): void {
  const found = MODEL_VARIANTS.find((name) => name === next)
  if (found !== undefined) emit('update:modelValue', found)
}

watch(
  () => props.assetRef,
  async (ref) => {
    asset.value = null
    error.value = ''
    if (ref === '') return
    const id = ref.replace('asset:', '')
    isLoading.value = true
    await raced.run(() => getAsset(id), {
      ok: (found) => (asset.value = found),
      fail: () => (error.value = '无法获取模型精度版本'),
      settled: () => (isLoading.value = false),
    })
  },
  { immediate: true },
)
</script>

<template>
  <div v-if="assetRef !== ''" class="flex flex-col gap-1.5">
    <DtSelect
      :model-value="modelValue"
      :options="options"
      label="模型精度"
      size="sm"
      hint="根据显示精度和加载性能选择；原始模型保留完整细节，加载耗时较长"
      @update:model-value="onPick"
    />
    <DtSpinner v-if="isLoading" />
    <DtNotice v-if="error !== ''" intent="danger">{{ error }}</DtNotice>
    <DtNotice v-else-if="staleWarning !== ''" intent="warning">
      {{ staleWarning }}
    </DtNotice>
  </div>
</template>
