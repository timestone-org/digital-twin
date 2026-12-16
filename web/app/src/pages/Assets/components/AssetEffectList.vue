<script setup lang="ts">
/**
 * @fileoverview 模型素材的声明式特效包管理区：上传 `.effect.json`、查看变量/主题/图层清单、预览、替换与删除。
 */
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
import { onUnmounted, ref, watch } from 'vue'

import {
  createModelEffect,
  deleteModelEffect,
  listModelEffects,
  parseModelEffectFile,
  updateModelEffect,
  type Asset,
  type ModelEffect,
} from '@/api/assets'
import { ASSET_BASE_URL } from '@/config/app'
import { formatDateTime } from '@/utils/datetime'
import { formatSize } from '@/utils/filesize'
import ModelEffectStudioDialog from './ModelEffectStudioDialog.vue'

const props = defineProps<{
  asset: Asset
  canManage: boolean
  previewId: string | null
}>()

const emit = defineEmits<{
  preview: [effect: ModelEffect | null]
}>()

const confirm = useConfirm()
const toast = useToast()

const effects = ref<ModelEffect[]>([])
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const studioOpen = ref(false)
const studioTarget = ref<ModelEffect | null>(null)
let fetchAbort: AbortController | null = null

function openCreateStudio(): void {
  studioTarget.value = null
  studioOpen.value = true
}

function openEditStudio(effect: ModelEffect): void {
  studioTarget.value = effect
  studioOpen.value = true
}

function onStudioSaved(saved: ModelEffect): void {
  const exists = effects.value.some((item) => item.id === saved.id)
  effects.value = exists
    ? effects.value.map((item) => (item.id === saved.id ? saved : item))
    : [saved, ...effects.value]
  emit('preview', saved)
}

async function loadEffects(): Promise<void> {
  fetchAbort?.abort()
  const controller = new AbortController()
  fetchAbort = controller
  loading.value = true
  error.value = ''
  try {
    const items = await listModelEffects(props.asset.id, controller.signal)
    if (!controller.signal.aborted) effects.value = items
  } catch (caught) {
    if (!controller.signal.aborted) {
      error.value =
        caught instanceof Error ? caught.message : '加载模型特效列表失败'
    }
  } finally {
    if (fetchAbort === controller) {
      fetchAbort = null
      loading.value = false
    }
  }
}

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
    emit('preview', saved)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '上传特效文件失败'
  } finally {
    busy.value = false
  }
}

async function onReplaceFile(
  effect: ModelEffect,
  files: File[],
): Promise<void> {
  const file = files[0]
  if (file === undefined || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const parsed = await parseModelEffectFile(file)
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
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '删除模型特效失败'
  } finally {
    busy.value = false
  }
}

function downloadEffect(effect: ModelEffect): void {
  const url = modelEffectUrl(ASSET_BASE_URL, props.asset.ref, effect.id)
  if (url === '') return
  const link = document.createElement('a')
  link.href = `${url}?v=${encodeURIComponent(effect.checksum)}`
  link.download = `${effect.name}.effect.json`
  link.click()
}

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

onUnmounted(() => {
  fetchAbort?.abort()
  fetchAbort = null
})
</script>

<template>
  <section class="dt-effect-list" :aria-busy="loading || busy">
    <header class="dt-effect-list__head">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="m-0 text-base font-semibold">模型特效文件</h2>
        <DtTag size="sm">{{ effects.length }} 份</DtTag>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <DtButton
          v-if="canManage"
          size="sm"
          icon="plus"
          :disabled="busy"
          @click="openCreateStudio"
        >
          可视化新建特效
        </DtButton>
        <DtFilePicker
          v-if="canManage"
          accept=".json,.effect.json,application/json"
          label="上传特效 (.json)"
          size="sm"
          :disabled="busy"
          @select="onUploadFiles"
        />
      </div>
    </header>

    <p class="m-0 text-xs text-text-secondary">
      上传声明式 3D
      特效包（.effect.json），即可在大屏孪生编辑器中将实时变量绑定到流线、热力、风机与信标等特效。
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
      该模型尚未上传特效文件。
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
            <DtTag size="sm">{{ effect.manifest.variables.length }} 变量</DtTag>
            <DtTag size="sm">{{ effect.manifest.themes.length }} 主题</DtTag>
            <DtTag size="sm">{{ effect.manifest.layers.length }} 图层</DtTag>
            <DtTag v-if="effect.manifest.hasXray" size="sm">X-Ray</DtTag>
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
            @click="openEditStudio(effect)"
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
    <ModelEffectStudioDialog
      v-if="canManage"
      v-model="studioOpen"
      :asset="asset"
      :effect="studioTarget"
      @saved="onStudioSaved"
    />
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
