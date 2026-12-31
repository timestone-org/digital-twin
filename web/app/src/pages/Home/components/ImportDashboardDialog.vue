<script setup lang="ts">
/** @fileoverview 大屏导出包导入确认弹窗，支持新建或覆盖已有大屏。 */

import { computed, ref, watch } from 'vue'
import {
  DtHelpTip,
  DtButton,
  DtCheckbox,
  DtInput,
  DtModal,
  DtNotice,
  DtSegmented,
  DtSelect,
} from '@dt/ui'
import type {
  DashboardExportPayload,
  DtSegmentedOption,
  DtSelectOption,
} from '@dt/contracts'

import InteractionNodeMapping from './InteractionNodeMapping.vue'
import { useInteractionMapping } from '../scripts/useInteractionMapping'
import type { ImportChoice } from '../scripts/workbenchWrites'

const props = withDefaults(
  defineProps<{
    open: boolean
    payload: DashboardExportPayload | null
    projectName?: string | undefined
    /** 目标项目下是否存在同名大屏。 */
    conflict: boolean
    loading?: boolean
    /** 目标项目中允许覆盖的大屏列表。 */
    targets: readonly { id: string; name: string }[]
    /** 是否正在加载可覆盖大屏列表。 */
    targetsLoading?: boolean
  }>(),
  { projectName: '', loading: false, targetsLoading: false },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
  'choose-file': []
  submit: [payload: ImportChoice]
}>()

// 导入方式选项
const MODES: readonly DtSegmentedOption[] = [
  { value: 'new', label: '新建大屏', icon: 'plus' },
  { value: 'overwrite', label: '覆盖已有大屏', icon: 'upload' },
]

const mode = ref<'new' | 'overwrite'>('new')
const newName = ref('')
const targetId = ref('')
const includePointBindings = ref(false)

const targetOptions = computed<DtSelectOption[]>(() =>
  props.targets.map((target) => ({ value: target.id, label: target.name })),
)

const targetName = computed(
  () =>
    props.targets.find((target) => target.id === targetId.value)?.name ?? '',
)

const nodeCount = computed(() => props.payload?.nodes.length ?? 0)

const mapping = useInteractionMapping(() => (props.open ? props.payload : null))

const canSubmit = computed(() => {
  if (props.loading || !mapping.ready.value) return false
  if (mode.value === 'overwrite') {
    return !props.targetsLoading && targetId.value !== ''
  }
  return newName.value.trim() !== ''
})

watch(
  [() => props.open, () => props.payload],
  ([open, incoming]) => {
    if (!open || incoming === null) return
    mode.value = 'new'
    newName.value = props.conflict ? `${incoming.name} 副本` : incoming.name
    targetId.value = props.targets[0]?.id ?? ''
    includePointBindings.value = false
  },
  { immediate: true },
)

watch(
  () => props.targets,
  (targets) => {
    if (!props.open) return
    if (!targets.some((target) => target.id === targetId.value)) {
      targetId.value = targets[0]?.id ?? ''
    }
  },
)

watch(
  () => props.conflict,
  (conflict) => {
    if (!props.open || !conflict || props.payload === null) return
    if (newName.value === props.payload.name) {
      newName.value = `${props.payload.name} 副本`
    }
  },
)

/**
 * 切换导入方式。
 * @param value 选中的模式标识
 */
function onMode(value: string): void {
  if (value === 'new' || value === 'overwrite') mode.value = value
}

/** 提交当前导入配置。 */
function submit(): void {
  if (!canSubmit.value) return
  emit('submit', {
    newName: mode.value === 'overwrite' ? '' : newName.value.trim(),
    targetDashboardId: mode.value === 'overwrite' ? targetId.value : null,
    ...(mapping.map.value === undefined
      ? {}
      : { interactionNodeMap: mapping.map.value }),
    includePointBindings: includePointBindings.value,
  })
}
</script>

<template>
  <DtModal
    :model-value="open"
    title="导入大屏"
    width="38rem"
    :close-on-backdrop="!loading"
    @update:model-value="
      (nextOpen) => {
        if (!loading) emit('update:open', nextOpen)
      }
    "
  >
    <div v-if="payload" class="flex flex-col gap-4">
      <div class="rounded-md border border-border-subtle bg-surface-sunken p-3">
        <p class="truncate text-sm text-text-primary">{{ payload.name }}</p>
        <p class="mt-1 text-2xs text-text-disabled">
          {{ payload.designWidth }} × {{ payload.designHeight }} ·
          {{ nodeCount }} 个节点 · 导入到
          {{ projectName === '' ? '当前项目' : projectName }}
        </p>
      </div>

      <DtButton
        size="sm"
        variant="ghost"
        class="self-start"
        :disabled="loading"
        @click="emit('choose-file')"
        >更换文件</DtButton
      >
      <InteractionNodeMapping
        :review="mapping.review.value"
        :choices="mapping.choices.value"
        :disabled="loading ?? false"
        @choose="mapping.choose"
      />

      <DtSegmented
        :model-value="mode"
        :options="MODES"
        aria-label="导入方式"
        @update:model-value="onMode"
      />

      <DtCheckbox
        v-model="includePointBindings"
        label="保留点位绑定"
        :disabled="loading"
      />
      <DtNotice icon="circle-question">
        {{
          includePointBindings
            ? '保留包内的实时、历史点位绑定及相关计算，不存在的点位会在导入后列出。'
            : '忽略实时、历史点位绑定及依赖它们的计算，导入后可重新选择点位。'
        }}
        布局、样式、静态值和台账绑定保持不变；不会导入点位本身。
      </DtNotice>

      <DtInput
        v-if="mode === 'new'"
        v-model="newName"
        label="新大屏名称"
        required
        @enter="submit"
      />
      <DtSelect
        v-else-if="!targetsLoading && targetOptions.length > 0"
        v-model="targetId"
        label="目标大屏"
        required
        :options="targetOptions"
      >
        <template #label-extra
          ><DtHelpTip
            label="目标大屏说明"
            text="导入内容将替换所选大屏的节点、绑定和主题，并保留该大屏的名称及 ID。"
        /></template>
      </DtSelect>

      <DtNotice
        v-if="conflict && mode === 'new'"
        intent="warning"
        icon="alert-triangle"
      >
        当前项目已有同名大屏，系统已添加「副本」后缀。可修改名称后导入。
      </DtNotice>
      <DtNotice
        v-if="mode === 'overwrite' && targetsLoading"
        icon="circle-question"
      >
        正在加载当前项目的大屏列表…
      </DtNotice>
      <DtNotice
        v-else-if="mode === 'overwrite' && targets.length === 0"
        intent="warning"
        icon="alert-triangle"
      >
        当前项目暂无可覆盖的大屏，请选择「新建大屏」。
      </DtNotice>
      <DtNotice
        v-else-if="mode === 'overwrite'"
        intent="danger"
        icon="alert-triangle"
      >
        导入后，{{
          targetName === '' ? '所选大屏' : `「${targetName}」`
        }}的节点、绑定与主题将被覆盖。此操作不可撤销。
      </DtNotice>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="loading"
        @click="
          () => {
            if (!loading) emit('update:open', false)
          }
        "
      >
        取消
      </DtButton>
      <DtButton
        :icon="mode === 'overwrite' ? 'upload' : 'plus'"
        :intent="mode === 'overwrite' ? 'danger' : 'primary'"
        :loading="loading ?? false"
        :disabled="!canSubmit"
        @click="submit"
      >
        {{ mode === 'overwrite' ? '覆盖导入' : '导入' }}
      </DtButton>
    </template>
  </DtModal>
</template>
