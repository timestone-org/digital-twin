<script setup lang="ts">
/** @fileoverview 导入三维特效包弹窗：支持选择或拖拽归档文件、下载示例清单、展示安全提示并进入调试台。 */
import type { EffectPluginImportResult } from '@dt/contracts'
import {
  DtButton,
  DtFilePicker,
  DtIconButton,
  DtInput,
  DtModal,
  DtNotice,
  DtSwitch,
  DtTag,
  useToast,
} from '@dt/ui'
import { computed, onUnmounted, ref, watch } from 'vue'

import {
  MAX_EFFECT_PLUGIN_ZIP_BYTES,
  importEffectPlugin,
} from '@/api/effectPlugins'
import { formatSize } from '@/utils/filesize'

// 示例特效包清单模板
const SAMPLE_PLUGIN_MANIFEST = {
  apiVersion: 1,
  slug: 'custom.sample-glow',
  name: '示例脉冲高亮',
  version: '1.0.0',
  category: 'indicator',
  runtime: 'declarative',
  entry: 'effect.json',
  description: '最小可用特效包清单示例',
  configSchema: {
    groups: [{ key: 'visual', label: '视觉样式' }],
    fields: [
      {
        key: 'color',
        label: '高亮颜色',
        type: 'color',
        group: 'visual',
        default: '#00cefc',
      },
      {
        key: 'intensity',
        label: '脉冲强度',
        type: 'number',
        group: 'visual',
        min: 0,
        max: 2,
        step: 0.1,
        default: 1,
      },
    ],
  },
  variables: [
    {
      key: 'alarm',
      label: '告警状态',
      kind: 'boolean',
      defaultValue: false,
    },
  ],
  presets: [
    {
      key: 'default',
      label: '默认态',
      config: { color: '#00cefc', intensity: 1 },
      variableValues: { alarm: 0 },
    },
  ],
}

const props = defineProps<{
  modelValue: boolean
  esmEnabled: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  imported: [result: EffectPluginImportResult]
  openStudio: [payload: { pluginId: string; warnings: readonly string[] }]
}>()

const toast = useToast()
const selectedFile = ref<File | null>(null)
const releaseNotes = ref('')
const autoPublish = ref(true)
const isDragging = ref(false)
const busy = ref(false)
const error = ref('')
const importedSummary = ref<EffectPluginImportResult | null>(null)

let revokeTimer: ReturnType<typeof setTimeout> | null = null
let pendingTemplateUrl: string | null = null

const isDirty = computed(
  () =>
    importedSummary.value === null &&
    (selectedFile.value !== null || releaseNotes.value.trim() !== ''),
)

const warningItems = computed(() =>
  (importedSummary.value?.securityWarnings ?? []).map((text, pos) => ({
    key: `${pos}-${text}`,
    text,
  })),
)

/** 清理示例清单下载产生的临时资源与定时器。 */
function cleanupTemplateUrl(): void {
  if (revokeTimer !== null) {
    clearTimeout(revokeTimer)
    revokeTimer = null
  }
  if (pendingTemplateUrl !== null) {
    URL.revokeObjectURL(pendingTemplateUrl)
    pendingTemplateUrl = null
  }
}

/** 关闭导入弹窗。 */
function close(): void {
  emit('update:modelValue', false)
}

/**
 * 校验并记录用户选中的特效包文件。
 * @param files 选中的文件列表
 */
function onSelectFiles(files: File[]): void {
  error.value = ''
  const file = files[0] ?? null
  if (file !== null && file.size > MAX_EFFECT_PLUGIN_ZIP_BYTES) {
    error.value = '特效包超出 5 MiB 上限，请精简贴图或代码后重试'
    selectedFile.value = null
    return
  }
  selectedFile.value = file
}

/**
 * 处理文件拖拽释放并选中首个文件。
 * @param event 拖拽释放事件
 */
function onDropFiles(event: DragEvent): void {
  isDragging.value = false
  if (busy.value) return
  const files = event.dataTransfer?.files
  if (files !== undefined && files.length > 0) {
    onSelectFiles(Array.from(files))
  }
}

/** 清除当前已选文件与错误提示。 */
function clearFile(): void {
  selectedFile.value = null
  error.value = ''
}

/** 生成并触发示例插件清单文件下载。 */
function downloadTemplateManifest(): void {
  cleanupTemplateUrl()
  const content = `${JSON.stringify(SAMPLE_PLUGIN_MANIFEST, null, 2)}\n`
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  pendingTemplateUrl = url
  const link = document.createElement('a')
  link.href = url
  link.download = 'plugin.json'
  document.body.appendChild(link)
  link.click()
  link.remove()
  revokeTimer = setTimeout(cleanupTemplateUrl, 1000)
}

/** 关闭当前弹窗并携带安全提示进入调试台。 */
function proceedToStudio(): void {
  const summary = importedSummary.value
  if (summary === null) return
  emit('openStudio', {
    pluginId: summary.plugin.id,
    warnings: [...summary.securityWarnings],
  })
  close()
}

/** 提交并导入当前选中的特效包。 */
async function submit(): Promise<void> {
  const file = selectedFile.value
  if (file === null || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const result = await importEffectPlugin(file, {
      autoPublish: autoPublish.value,
      releaseNotes: releaseNotes.value,
    })
    toast.success(`已导入特效「${result.plugin.name}」`)
    selectedFile.value = null
    releaseNotes.value = ''
    emit('imported', result)
    if (result.securityWarnings.length > 0) {
      importedSummary.value = result
      return
    }
    close()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '导入特效包失败'
  } finally {
    busy.value = false
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    selectedFile.value = null
    releaseNotes.value = ''
    autoPublish.value = true
    isDragging.value = false
    error.value = ''
    importedSummary.value = null
  },
)

onUnmounted(cleanupTemplateUrl)
</script>

<template>
  <DtModal
    :model-value="modelValue"
    title="导入特效包"
    width="38rem"
    :dirty="isDirty"
    :close-on-backdrop="!busy"
    @update:model-value="
      () => {
        if (!busy) close()
      }
    "
  >
    <div v-if="importedSummary !== null" class="flex flex-col gap-3">
      <DtNotice intent="success">
        已导入特效「{{ importedSummary.plugin.name }}」（v{{
          importedSummary.version.version
        }}），请查阅下方安全校验提示后继续调试。
      </DtNotice>

      <div class="flex flex-col gap-2">
        <DtNotice
          v-for="item in warningItems"
          :key="item.key"
          intent="warning"
          icon="alert-triangle"
        >
          {{ item.text }}
        </DtNotice>
      </div>
    </div>

    <div v-else class="flex flex-col gap-3.5">
      <p class="m-0 text-xs text-text-secondary">
        支持上传 <code>.dtefx.zip</code> 特效包（上限 5
        MiB），系统将自动完成结构与安全校验后入库。
      </p>

      <DtNotice v-if="!esmEnabled" intent="warning">
        当前环境暂未启用高级脚本特效，仅支持导入常规与着色器特效包。如需启用请联系系统管理员。
      </DtNotice>

      <div
        class="dt-plugin-import__drop"
        :class="{ 'is-dragging': isDragging }"
        @dragover.prevent="isDragging = !busy"
        @dragleave="isDragging = false"
        @drop.prevent="onDropFiles"
      >
        <DtFilePicker
          accept=".zip,.dtefx.zip,application/zip"
          label="选择 .dtefx.zip 特效包"
          size="sm"
          :disabled="busy"
          @select="onSelectFiles"
        />
        <div
          v-if="selectedFile !== null"
          class="flex flex-wrap items-center gap-2 text-xs text-text-primary"
        >
          <DtTag mono>{{ selectedFile.name }}</DtTag>
          <span class="text-text-secondary">
            {{ formatSize(selectedFile.size) }}
          </span>
          <DtIconButton
            icon="close"
            label="清除已选文件"
            variant="ghost"
            intent="neutral"
            size="sm"
            :disabled="busy"
            @click="clearFile"
          />
        </div>
        <span v-else class="text-xs text-text-disabled">
          可将 .dtefx.zip 特效包拖拽到此处，或点击上方按钮选择文件
        </span>
      </div>

      <DtInput
        v-model="releaseNotes"
        label="更新说明（可选）"
        placeholder="例如：新增高液位脉冲告警色与波纹参数"
        size="sm"
        :disabled="busy"
      />

      <DtSwitch
        v-model="autoPublish"
        label="导入后立即可用（正式发布；取消勾选可先以草稿试用）"
        size="sm"
        :disabled="busy"
      />

      <details class="dt-plugin-import__help text-xs text-text-secondary">
        <summary
          class="cursor-pointer select-none font-medium text-text-primary"
        >
          开发与打包规范提示（面向特效开发者）
        </summary>
        <div class="mt-2 flex flex-col gap-2">
          <p class="m-0">
            归档根目录需包含 plugin.json 清单与入口文件（如 effect.json 或
            index.mjs）。
          </p>
          <p class="m-0">
            必填字段：apiVersion（当前为
            1）、slug、name、version、category、runtime、entry；可选声明：configSchema、variables、presets。
          </p>
          <div>
            <DtButton
              type="button"
              size="xs"
              variant="outline"
              intent="neutral"
              icon="download"
              @click="downloadTemplateManifest"
            >
              下载示例包模板 (plugin.json)
            </DtButton>
          </div>
        </div>
      </details>

      <DtNotice v-if="error !== ''" intent="danger" role="alert">
        {{ error }}
      </DtNotice>
    </div>

    <template #footer>
      <template v-if="importedSummary !== null">
        <DtButton variant="ghost" intent="neutral" @click="close">
          关闭
        </DtButton>
        <DtButton icon="sparkles" @click="proceedToStudio">
          知道了，进入调试工作台
        </DtButton>
      </template>
      <template v-else>
        <DtButton
          variant="ghost"
          intent="neutral"
          :disabled="busy"
          @click="
            () => {
              if (!busy) close()
            }
          "
        >
          取消
        </DtButton>
        <DtButton
          icon="upload"
          :disabled="selectedFile === null"
          :loading="busy"
          @click="submit"
        >
          校验并导入
        </DtButton>
      </template>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-plugin-import__drop {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 14px;
  border: 1px dashed var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  transition: border-color 0.15s ease;

  &.is-dragging {
    border-color: var(--border-focus);
  }
}

.dt-plugin-import__help {
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
}
</style>
