<script setup lang="ts">
/** @fileoverview 模型素材特效方案管理区，支持新建、编辑、导入、替换、预览、下载与删除。 */
import { modelEffectUrl } from '@dt/contracts'
import {
  DtButton,
  DtFilePicker,
  DtIconButton,
  DtNotice,
  DtSpinner,
  DtTag,
  useConfirm,
  useToast,
} from '@dt/ui'
import { computed, onUnmounted, ref, watch } from 'vue'

import {
  createModelEffect,
  deleteModelEffect,
  listModelEffects,
  parseModelEffectFile,
  updateModelEffect,
  type Asset,
  type ModelEffect,
} from '@/api/assets'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { ASSET_BASE_URL } from '@/config/app'
import { formatDateTime } from '@/utils/datetime'
import { formatSize } from '@/utils/filesize'
import {
  buildModelEffectSlotSummaries,
  type ModelEffectSlotSummary,
} from '../scripts/effectPluginHelpers'

const props = defineProps<{
  asset: Asset
  canManage: boolean
  previewId: string | null
}>()

const emit = defineEmits<{
  preview: [effect: ModelEffect | null]
  createEffect: []
  editEffect: [effect: ModelEffect]
  effectsChanged: []
}>()

const confirm = useConfirm()
const toast = useToast()
const effectsFetch = useRacedFetch()

const effects = ref<ModelEffect[]>([])
const loading = ref(false)
const busy = ref(false)
const error = ref('')

const slotSummariesById = computed(() => {
  const map = new Map<string, readonly ModelEffectSlotSummary[]>()
  for (const item of effects.value) {
    map.set(item.id, buildModelEffectSlotSummaries(item))
  }
  return map
})

/** 加载当前模型的特效方案列表。 */
async function loadEffects(): Promise<void> {
  loading.value = true
  error.value = ''
  await effectsFetch.run((signal) => listModelEffects(props.asset.id, signal), {
    ok: (items) => {
      effects.value = items
    },
    fail: (caught) => {
      error.value =
        caught instanceof Error ? caught.message : '加载模型特效列表失败'
    },
    settled: () => {
      loading.value = false
    },
  })
}

/**
 * 导入并保存新特效方案文件。
 * @param files 选中的特效文件列表
 */
async function onUploadFiles(files: File[]): Promise<void> {
  const file = files[0]
  if (file === undefined || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const parsed = await parseModelEffectFile(file)
    const saved = await createModelEffect(props.asset.id, parsed)
    effects.value = [saved, ...effects.value]
    toast.success(`已上传特效「${saved.name}」`)
    emit('effectsChanged')
    emit('preview', saved)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '上传特效文件失败'
  } finally {
    busy.value = false
  }
}

/**
 * 使用新文件替换指定特效方案的配置。
 * @param effect 待替换的特效方案
 * @param files 选中的新特效文件列表
 */
async function onReplaceFile(
  effect: ModelEffect,
  files: File[],
): Promise<void> {
  const file = files[0]
  if (file === undefined || busy.value) return
  error.value = ''
  try {
    const parsed = await parseModelEffectFile(file)
    const ok = await confirm.ask({
      title: '替换特效配置',
      message: `确认使用「${file.name}」替换特效方案「${effect.name}」的 JSON 配置？原配置将被覆盖。`,
      confirmText: '确认替换',
      danger: true,
    })
    if (!ok) return
    busy.value = true
    const saved = await updateModelEffect(props.asset.id, effect.id, {
      description: parsed.description || effect.description,
      definition: parsed.definition,
    })
    effects.value = effects.value.map((item) =>
      item.id === saved.id ? saved : item,
    )
    toast.success(`已更新特效「${saved.name}」`)
    if (props.previewId === saved.id) emit('preview', saved)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '替换特效文件失败'
  } finally {
    busy.value = false
  }
}

/**
 * 删除指定特效方案。
 * @param effect 待删除的特效方案
 */
async function onRemove(effect: ModelEffect): Promise<void> {
  const ok = await confirm.ask({
    title: '删除模型特效',
    message: `确认删除特效「${effect.name}」？引用该特效的大屏将不再渲染该特效层。`,
    confirmText: '确认删除',
    danger: true,
  })
  if (!ok) return
  busy.value = true
  error.value = ''
  try {
    await deleteModelEffect(props.asset.id, effect.id)
    effects.value = effects.value.filter((item) => item.id !== effect.id)
    if (props.previewId === effect.id) emit('preview', null)
    toast.success('已删除模型特效')
    emit('effectsChanged')
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '删除模型特效失败'
  } finally {
    busy.value = false
  }
}

/**
 * 下载指定特效方案文件。
 * @param effect 待下载的特效方案
 */
function downloadEffect(effect: ModelEffect): void {
  const url = modelEffectUrl(ASSET_BASE_URL, props.asset.ref, effect.id)
  if (url === '') return
  const link = document.createElement('a')
  link.href = `${url}?v=${encodeURIComponent(effect.checksum)}`
  link.download = `${effect.name}.effect.json`
  link.click()
}

/**
 * 切换指定特效方案的预览状态。
 * @param effect 目标特效方案
 */
function togglePreview(effect: ModelEffect): void {
  emit('preview', props.previewId === effect.id ? null : effect)
}

watch(
  () => props.asset.id,
  () => {
    emit('preview', null)
    void loadEffects()
  },
  { immediate: true },
)

onUnmounted(() => effectsFetch.cancel())
</script>

<template>
  <section class="dt-effect-list" :aria-busy="loading || busy">
    <header class="dt-effect-list__head">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="m-0 text-base font-semibold">模型特效</h3>
        <DtTag size="sm">{{ effects.length }} 套</DtTag>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <DtButton
          v-if="canManage"
          size="sm"
          icon="plus"
          :disabled="busy"
          @click="emit('createEffect')"
        >
          新建特效方案
        </DtButton>
        <DtFilePicker
          v-if="canManage"
          accept=".json,.effect.json,application/json"
          label="导入旧版 (.json)"
          size="sm"
          :disabled="busy"
          @select="onUploadFiles"
        />
      </div>
    </header>

    <p class="m-0 text-xs text-text-secondary">
      可自由组合素材库特效并实时调节参数，或导入旧版声明式
      .effect.json，在大屏孪生编辑器中与实时点位联动。
    </p>

    <DtNotice v-if="error" intent="danger" role="alert">{{ error }}</DtNotice>

    <div
      v-if="loading"
      class="flex items-center gap-2 py-2 text-xs text-text-secondary"
    >
      <DtSpinner :size="14" />
      <span>正在加载模型特效…</span>
    </div>

    <div
      v-else-if="effects.length === 0"
      class="dt-effect-list__empty text-xs text-text-secondary"
    >
      该模型尚未配置特效方案，点击右上角「新建特效方案」快速开始。
    </div>

    <ul v-else class="dt-effect-list__items">
      <li
        v-for="effect in effects"
        :key="effect.id"
        class="dt-effect-list__item"
        :class="{ 'is-active': previewId === effect.id }"
      >
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <strong class="truncate text-sm text-text-primary">
              {{ effect.name }}
            </strong>
            <DtTag
              size="sm"
              :intent="effect.schemaVersion === 2 ? 'info' : 'neutral'"
            >
              {{ effect.schemaVersion === 2 ? '组合方案' : '声明式 v1' }}
            </DtTag>
            <DtTag
              v-for="slot in (slotSummariesById.get(effect.id) ?? []).slice(
                0,
                3,
              )"
              :key="slot.key"
              size="sm"
            >
              {{ slot.label }}
            </DtTag>
            <DtTag
              v-if="(slotSummariesById.get(effect.id) ?? []).length > 3"
              size="sm"
            >
              +{{ (slotSummariesById.get(effect.id) ?? []).length - 3 }} 项
            </DtTag>
            <DtTag v-if="effect.manifest.variables.length > 0" size="sm">
              {{ effect.manifest.variables.length }} 变量
            </DtTag>
            <DtTag v-if="effect.manifest.themes.length > 0" size="sm">
              {{ effect.manifest.themes.length }} 主题
            </DtTag>
            <DtTag v-if="effect.manifest.hasXray" size="sm">外壳透视</DtTag>
          </div>
          <p
            v-if="effect.description"
            class="mt-1 mb-0 truncate text-xs text-text-secondary"
          >
            {{ effect.description }}
          </p>
          <p class="mt-1 mb-0 text-xs text-text-disabled">
            {{ formatSize(effect.sizeBytes) }} ·
            {{ formatDateTime(effect.updatedAt) }}
          </p>
        </div>

        <div class="flex shrink-0 flex-wrap items-center gap-1">
          <DtButton
            size="sm"
            variant="soft"
            icon="sparkles"
            :pressed="previewId === effect.id"
            @click="togglePreview(effect)"
          >
            {{ previewId === effect.id ? '关闭预览' : '预览效果' }}
          </DtButton>
          <DtButton
            v-if="canManage"
            size="sm"
            variant="outline"
            icon="settings-2"
            :disabled="busy"
            @click="emit('editEffect', effect)"
          >
            配置
          </DtButton>
          <DtIconButton
            size="sm"
            variant="ghost"
            intent="neutral"
            icon="download"
            label="下载特效文件"
            @click="downloadEffect(effect)"
          />
          <DtFilePicker
            v-if="canManage"
            accept=".json,.effect.json,application/json"
            label="替换"
            size="sm"
            :disabled="busy"
            @select="onReplaceFile(effect, $event)"
          />
          <DtIconButton
            v-if="canManage"
            size="sm"
            variant="ghost"
            intent="danger"
            icon="trash"
            label="删除特效"
            :disabled="busy"
            @click="onRemove(effect)"
          />
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped lang="scss">
.dt-effect-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);

  &__head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  &__empty {
    padding: 8px 0;
  }

  &__items {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  &__item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-base);

    &.is-active {
      border-color: var(--border-focus);
    }
  }
}
</style>
