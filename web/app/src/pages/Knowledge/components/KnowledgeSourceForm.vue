<script setup lang="ts">
/** @fileoverview 平台来源配置：显式字段，不收 URL 或凭据。 */
import { computed, ref, watch } from 'vue'
import { DtButton, DtCheckbox, DtDisclosure, DtInput, DtNotice } from '@dt/ui'
import { sourceConfig } from '../scripts/sourceMetadata'
import type { KnowledgeSource, PlatformSourceConfig } from '@/api/knowledge'
import { isCursorPlatformPath } from '../scripts/sourcePath'
import { usePlatformSourcePreview } from '../scripts/usePlatformSourcePreview'

const props = defineProps<{
  baseId: string
  isBusy: boolean
  source?: KnowledgeSource | undefined
}>()
const emit = defineEmits<{
  submit: [name: string, config: PlatformSourceConfig]
  cancel: []
  dirty: [value: boolean]
}>()
const name = ref('')
const path = ref('')
const idField = ref('row_id')
const titleField = ref('')
const pageParam = ref('page')
const sizeParam = ref('size')
const isAcknowledged = ref(false)
// 常用平台来源预设列表
const PRESETS = [
  { label: '台账目录', path: '/api/v1/platform/dataset-tables' },
  { label: '空调台账', path: '/api/v1/platform/ac-units' },
]
const initial = computed(() => sourceConfig(props.source))
watch(
  () => props.source,
  (source) => {
    const values = sourceConfig(source)
    name.value = source?.name ?? ''
    path.value = values.path
    idField.value = values.id_field
    titleField.value = values.title_field
    pageParam.value = values.page_param
    sizeParam.value = values.size_param
    isAcknowledged.value = false
  },
  { immediate: true },
)
const needsAcknowledgement = computed(
  () => props.source === undefined || path.value.trim() !== initial.value.path,
)
const isDirty = computed(
  () =>
    name.value !== (props.source?.name ?? '') ||
    path.value !== initial.value.path ||
    idField.value !== initial.value.id_field ||
    titleField.value !== initial.value.title_field ||
    pageParam.value !== initial.value.page_param ||
    sizeParam.value !== initial.value.size_param ||
    isAcknowledged.value,
)
watch(isDirty, (value) => emit('dirty', value), { immediate: true })
const config = computed<PlatformSourceConfig>(() => ({
  path: path.value.trim(),
  id_field: idField.value.trim(),
  title_field: titleField.value.trim(),
  page_param: pageParam.value.trim(),
  size_param: sizeParam.value.trim(),
}))
watch(
  () => config.value.path,
  () => {
    isAcknowledged.value = false
  },
)
const hasStoredPath = computed(
  () => props.source !== undefined && config.value.path === initial.value.path,
)
const isCursorPath = computed(() => isCursorPlatformPath(config.value.path))
const hasValidPath = computed(
  () => !isCursorPath.value && isPlatformPath(config.value.path),
)
const pathError = computed(() =>
  isCursorPath.value
    ? '目前只支持 page/size 页码集合，不能读取使用 after 游标的台账记录。'
    : !hasStoredPath.value && path.value !== '' && !hasValidPath.value
      ? '填写 /api/v1/platform/ 开头的平台路径，不含域名、查询参数或片段。'
      : '',
)
const nameError = computed(() =>
  [...name.value.trim()].length > 120 ? '来源名称最多 120 个字符。' : '',
)
const hasValidPaging = computed(
  () =>
    config.value.page_param !== '' &&
    config.value.size_param !== '' &&
    config.value.page_param !== config.value.size_param,
)
const usesCustomPaging = computed(
  () =>
    initial.value.page_param !== 'page' || initial.value.size_param !== 'size',
)
const hasValidFields = computed(
  () => config.value.id_field !== '' && hasValidPaging.value,
)
const canPreview = computed(
  () => props.baseId !== '' && hasValidPath.value && hasValidFields.value,
)
const preview = usePlatformSourcePreview(() => props.baseId, config)
const isValid = computed(
  () =>
    name.value.trim().length > 0 &&
    nameError.value === '' &&
    (hasStoredPath.value || hasValidPath.value) &&
    hasValidFields.value &&
    (!needsAcknowledgement.value || isAcknowledged.value),
)

/**
 * 校验输入值是否为合法平台相对路径。
 * @param value 待校验的路径字符串
 */
function isPlatformPath(value: string): boolean {
  return (
    /^\/api\/v1\/platform\/[A-Za-z0-9/_-]+$/.test(value) &&
    !value.includes('//')
  )
}

/**
 * 将预设来源配置填入表单。
 * @param preset 选中的平台来源预设
 */
function usePreset(preset: (typeof PRESETS)[number]): void {
  if (
    name.value.trim() === '' ||
    PRESETS.some((one) => one.label === name.value)
  ) {
    name.value = preset.label
  }
  path.value = preset.path
  idField.value = 'id'
  titleField.value = 'name'
  pageParam.value = 'page'
  sizeParam.value = 'size'
}

/** 试读当前配置的平台来源样例记录。 */
function readPreview(): void {
  if (canPreview.value && !props.isBusy) void preview.read()
}

/** 校验并提交平台来源配置。 */
function submit(): void {
  if (!isValid.value || props.isBusy) return
  emit('submit', name.value.trim(), config.value)
}
</script>

<template>
  <form class="flex flex-col gap-3" @submit.prevent="submit">
    <h3 class="text-sm font-medium text-text-title">
      {{ source ? '编辑平台来源' : '添加平台来源' }}
    </h3>
    <DtNotice intent="info"
      >使用当前账号读取，不保存凭据。添加后请手动同步。</DtNotice
    >
    <div v-if="!source" class="flex flex-wrap items-center gap-2">
      <span class="text-sm text-text-secondary">常用来源</span>
      <DtButton
        v-for="preset in PRESETS"
        :key="preset.path"
        variant="outline"
        size="sm"
        :disabled="isBusy"
        @click="usePreset(preset)"
      >
        {{ preset.label }}
      </DtButton>
    </div>
    <DtInput
      v-model="name"
      name="source-name"
      label="来源名称"
      required
      :error="nameError"
      :disabled="isBusy"
    />
    <DtInput
      v-model="path"
      name="source-path"
      label="平台路径"
      required
      placeholder="/api/v1/platform/dataset-tables"
      hint="仅支持常规分页集合接口（page / size）。"
      :error="pathError"
      :disabled="isBusy || source?.canChangeIdentity === false"
    />
    <div class="grid grid-cols-2 gap-3">
      <DtInput
        v-model="idField"
        name="source-id-field"
        label="行标识字段"
        required
        :disabled="isBusy || source?.canChangeIdentity === false"
      />
      <DtInput
        v-model="titleField"
        name="source-title-field"
        label="标题字段"
        hint="留空则用行标识"
        :disabled="isBusy"
      />
    </div>
    <DtNotice
      v-if="pageParam.trim() !== '' && pageParam.trim() === sizeParam.trim()"
      intent="warning"
      >页码和每页条数参数名不能相同。</DtNotice
    >
    <DtNotice v-if="source?.canChangeIdentity === false" intent="info"
      >已有导入资料；更换路径或行标识字段请新建来源。</DtNotice
    >
    <DtButton
      variant="outline"
      :disabled="!canPreview || isBusy"
      :loading="preview.isReading.value"
      @click="readPreview"
    >
      试读一条记录
    </DtButton>
    <DtNotice
      v-if="preview.error.value !== ''"
      class="break-all"
      intent="danger"
    >
      {{ preview.error.value }}
    </DtNotice>
    <DtNotice
      v-else-if="preview.result.value?.sample"
      class="break-all"
      intent="success"
    >
      样例标识 {{ preview.result.value.sample.id }}，标题
      {{ preview.result.value.sample.title
      }}{{
        preview.result.value.sample.is_title_fallback ? '（沿用行标识）' : ''
      }}
    </DtNotice>
    <DtNotice v-else-if="preview.result.value" intent="info">
      连接正常，当前账号未读到可供核对的样例。
    </DtNotice>
    <DtDisclosure title="分页参数" :default-open="usesCustomPaging">
      <div class="grid grid-cols-2 gap-3">
        <DtInput
          v-model="pageParam"
          name="source-page-param"
          label="页码参数名"
          required
          :disabled="isBusy"
        />
        <DtInput
          v-model="sizeParam"
          name="source-size-param"
          label="每页条数参数名"
          required
          :disabled="isBusy"
        />
      </div>
    </DtDisclosure>
    <DtCheckbox
      v-if="needsAcknowledgement"
      v-model="isAcknowledged"
      label="我确认这些资料可供拥有「知识库使用」权限的成员检索"
      :disabled="isBusy"
    />
    <DtButton
      :disabled="!isValid || isBusy"
      :loading="isBusy"
      @click="submit"
      >{{ source ? '保存来源' : '添加来源' }}</DtButton
    >
    <DtButton
      v-if="source"
      variant="ghost"
      :disabled="isBusy"
      @click="$emit('cancel')"
      >取消编辑</DtButton
    >
  </form>
</template>
