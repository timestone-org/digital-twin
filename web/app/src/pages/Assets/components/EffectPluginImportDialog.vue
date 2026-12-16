<script setup lang="ts">
/**
 * @fileoverview 导入 `.dtefx.zip` 三维特效插件包弹窗：选择归档、填写版本说明、触发服务端安检入库。
 */
import type { EffectPluginImportResult } from '@dt/contracts'
import {
  DtButton,
  DtFilePicker,
  DtInput,
  DtModal,
  DtNotice,
  DtSwitch,
  DtTag,
  useToast,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import {
  MAX_EFFECT_PLUGIN_ZIP_BYTES,
  importEffectPlugin,
} from '@/api/effectPlugins'
import { formatSize } from '@/utils/filesize'

const props = defineProps<{
  modelValue: boolean
  esmEnabled: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  imported: [result: EffectPluginImportResult]
}>()

const toast = useToast()
const selectedFile = ref<File | null>(null)
const releaseNotes = ref('')
const autoPublish = ref(false)
const busy = ref(false)
const error = ref('')

const isDirty = computed(
  () => selectedFile.value !== null || releaseNotes.value.trim() !== '',
)

function close(): void {
  emit('update:modelValue', false)
}

function onSelectFiles(files: File[]): void {
  error.value = ''
  const file = files[0] ?? null
  if (file !== null && file.size > MAX_EFFECT_PLUGIN_ZIP_BYTES) {
    error.value = '插件包超出 5 MiB 上限，请精简纹理或代码后重试'
    selectedFile.value = null
    return
  }
  selectedFile.value = file
}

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
    toast.success(
      `已导入特效插件「${result.plugin.name}」v${result.version.version}`,
    )
    selectedFile.value = null
    releaseNotes.value = ''
    emit('imported', result)
    close()
  } catch (caught) {
    error.value =
      caught instanceof Error ? caught.message : '导入特效插件包失败'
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
    autoPublish.value = false
    error.value = ''
  },
)
</script>

<template>
  <DtModal
    :model-value="modelValue"
    title="导入特效插件包"
    width="38rem"
    :dirty="isDirty"
    @update:model-value="close"
  >
    <div class="flex flex-col gap-3.5">
      <p class="m-0 text-xs text-text-secondary">
        支持符合《三维模型特效插件包开发规范》的
        <code>.dtefx.zip</code>
        归档包（上限 5 MiB）。服务端将自动校验目录结构、<code>plugin.json</code>
        清单、GLSL/ESM 静态安全规则后入库。
      </p>

      <DtNotice v-if="!esmEnabled" intent="warning">
        当前部署未开启 ESM
        脚本插件开关（PLATFORM_EFFECT_PLUGIN_ESM_ENABLED=false），仅允许导入
        declarative 与 shader 类型插件。
      </DtNotice>

      <div class="dt-plugin-import__drop">
        <DtFilePicker
          accept=".zip,.dtefx.zip,application/zip"
          label="选择 .dtefx.zip 插件包"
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
        </div>
        <span v-else class="text-xs text-text-disabled">
          尚未选择文件（推荐先用 scripts/pack_effect_plugin.py 离线打包校验）
        </span>
      </div>

      <DtInput
        v-model="releaseNotes"
        label="版本说明（可选）"
        placeholder="例如：新增高液位脉冲告警色与波纹参数"
        size="sm"
        :disabled="busy"
      />

      <DtSwitch
        v-model="autoPublish"
        label="导入后直接发布为正式版本（推荐先保留草稿在素材库试演后再发布）"
        size="sm"
        :disabled="busy"
      />

      <DtNotice v-if="error !== ''" intent="danger" role="alert">
        {{ error }}
      </DtNotice>
    </div>

    <template #footer>
      <DtButton variant="outline" intent="neutral" @click="close">
        取消
      </DtButton>
      <DtButton
        icon="upload"
        :disabled="selectedFile === null"
        :loading="busy"
        @click="submit"
      >
        开始校验并导入
      </DtButton>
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
}
</style>
