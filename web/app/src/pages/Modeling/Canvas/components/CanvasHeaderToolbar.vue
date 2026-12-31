<script setup lang="ts">
/**
 * @fileoverview 建模画布顶栏动作条：常驻保存与训练控制，工作流跳转、定时与运行选项按宽收纳。
 */
import type {
  DtToolbarItem,
  ModelingPipeline,
  ModelingRun,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtHelpTip,
  DtIconButton,
  DtToolbar,
} from '@dt/ui'
import { computed, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'

import PermGuard from '@/components/PermGuard.vue'
import { useAuthStore } from '@/stores/auth'
import PipelineScheduleDialog from '../../components/PipelineScheduleDialog.vue'
import { useRunOps } from '../../scripts/useRunOps'

const props = defineProps<{
  pipeline: ModelingPipeline | null
  run: ModelingRun | null
  isReplaying: boolean
  isReadonly: boolean
  isDirty: boolean
  isSaving: boolean
  isRunning: boolean
  isStarting: boolean
  isCancelling?: boolean | undefined
  isRunBlocked: boolean
  isSaveBlocked: boolean
  maxWidth?: number | undefined
}>()

const emit = defineEmits<{
  published: []
  leaveReplay: []
  save: []
  run: []
  trainAndDeploy: []
  cancel: []
}>()

const isKeepingFrames = defineModel<boolean>('isKeepingFrames', {
  required: true,
})

const auth = useAuthStore()
const router = useRouter()
const scheduleOpen = ref(false)
const ops = useRunOps(() => emit('published'))

const canManage = computed(() => auth.can([PERMISSION_CODES.modelingManage]))
const canRun = computed(() => auth.can([PERMISSION_CODES.modelingRun]))
const canPublish = computed(() => auth.can([PERMISSION_CODES.modelingPublish]))

const canShowPublishRun = computed(
  () =>
    props.pipeline !== null &&
    props.run?.status === 'succeeded' &&
    canPublish.value,
)
const isPublishPending = computed(
  () => props.run?.publication_status === 'pending',
)
const isCancelPending = computed(
  () => props.isCancelling === true || props.run?.status === 'cancelling',
)

const toolbarItems = computed<DtToolbarItem[]>(() => {
  const items: DtToolbarItem[] = []
  if (props.pipeline !== null) {
    items.push(
      {
        id: 'runs',
        label: '训练记录',
        icon: 'list-checks',
        priority: 4,
        group: '工作流',
        minWidth: 32,
      },
      {
        id: 'models',
        label: '训练模型',
        icon: 'layers',
        priority: 5,
        group: '工作流',
        minWidth: 32,
      },
    )
    if (canShowPublishRun.value) {
      items.push({
        id: 'publishRun',
        label: isPublishPending.value ? '正在发布…' : '发布本次模型',
        icon: 'share',
        priority: 1,
        group: '运行与发布',
        disabled: isPublishPending.value || ops.busyId.value !== '',
        minWidth: 108,
      })
    }
    if (canRun.value) {
      items.push({
        id: 'schedule',
        label: '定时训练',
        icon: 'calendar',
        priority: 3,
        group: '工作流',
        disabled: props.isReadonly,
        minWidth: 32,
      })
    }
  }
  if (canRun.value) {
    items.push({
      id: 'keepFrames',
      label: '保留完整结果',
      priority: 2,
      group: '运行选项',
      keepOpen: true,
      minWidth: 132,
    })
    if (!props.isRunning && canPublish.value) {
      items.push({
        id: 'trainAndDeploy',
        label: '训练并发布',
        icon: 'share',
        priority: 1,
        group: '运行与发布',
        disabled: props.isRunBlocked || props.isStarting,
        minWidth: 106,
      })
    }
  }
  return items
})

/**
 * 处理收纳在溢出菜单中的工具条操作。
 * @param item 被选中的工具条项
 */
function onOverflowSelect(item: DtToolbarItem): void {
  const pipelineId = props.pipeline?.id
  if (item.id === 'runs' && pipelineId) {
    void router.push(`/modeling/runs?pipeline_id=${pipelineId}`)
  } else if (item.id === 'models' && pipelineId) {
    void router.push(`/modeling/models?pipeline_id=${pipelineId}`)
  } else if (item.id === 'publishRun' && props.run) {
    void ops.publish(props.run.id)
  } else if (item.id === 'schedule') {
    scheduleOpen.value = true
  } else if (item.id === 'trainAndDeploy') {
    emit('trainAndDeploy')
  }
}
</script>

<template>
  <DtToolbar
    label="建模工作流工具条"
    more-label="更多工作流操作"
    :items="toolbarItems"
    :max-width="maxWidth"
    @select="onOverflowSelect"
  >
    <template #item-runs>
      <RouterLink
        v-if="pipeline"
        v-slot="{ navigate }"
        :to="`/modeling/runs?pipeline_id=${pipeline.id}`"
        custom
      >
        <DtIconButton
          size="sm"
          variant="ghost"
          icon="list-checks"
          label="训练记录"
          tooltip="查看训练记录"
          @click="navigate"
        />
      </RouterLink>
    </template>

    <template #item-models>
      <RouterLink
        v-if="pipeline"
        v-slot="{ navigate }"
        :to="`/modeling/models?pipeline_id=${pipeline.id}`"
        custom
      >
        <DtIconButton
          size="sm"
          variant="ghost"
          icon="layers"
          label="训练模型"
          tooltip="查看训练模型"
          @click="navigate"
        />
      </RouterLink>
    </template>

    <template #item-publishRun>
      <DtButton
        size="sm"
        variant="outline"
        :disabled="isPublishPending"
        :loading="ops.busyId.value !== ''"
        @click="props.run && void ops.publish(props.run.id)"
      >
        {{ isPublishPending ? '正在发布…' : '发布本次模型' }}
      </DtButton>
    </template>

    <template #item-schedule>
      <DtIconButton
        variant="ghost"
        size="sm"
        icon="calendar"
        label="定时训练"
        tooltip="设置定时训练"
        :disabled="isReadonly"
        @click="scheduleOpen = true"
      />
    </template>

    <template #item-keepFrames>
      <span class="inline-flex shrink-0 items-center gap-1">
        <DtCheckbox
          v-model="isKeepingFrames"
          class="shrink-0 whitespace-nowrap"
          label="保留完整结果"
        />
        <DtHelpTip
          label="保留完整结果说明"
          text="保存各步骤的完整数据，便于在训练结果中下载和核对。启用后会增加存储用量。"
        />
      </span>
    </template>
    <template #overflow-keepFrames>
      <div class="flex items-center justify-between gap-2 text-xs">
        <DtCheckbox v-model="isKeepingFrames" label="保留完整结果" />
        <DtHelpTip
          label="保留完整结果说明"
          text="保存各步骤的完整数据，便于在训练结果中下载和核对。启用后会增加存储用量。"
        />
      </div>
    </template>

    <template #item-trainAndDeploy>
      <DtButton
        size="sm"
        variant="outline"
        icon="share"
        :disabled="isRunBlocked"
        :loading="isStarting"
        @click="emit('trainAndDeploy')"
      >
        训练并发布
      </DtButton>
    </template>

    <template #end>
      <DtButton
        v-if="isReplaying"
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="undo"
        @click="emit('leaveReplay')"
      >
        回到编辑
      </DtButton>
      <DtIconButton
        v-if="canManage"
        variant="outline"
        size="sm"
        :disabled="isReadonly || !isDirty || isSaveBlocked"
        :loading="isSaving"
        intent="primary"
        icon="save"
        label="保存"
        tooltip="保存工作流"
        @click="emit('save')"
      />
      <PermGuard :codes="[PERMISSION_CODES.modelingRun]" explain>
        <DtButton
          v-if="isRunning"
          size="sm"
          icon="power-off"
          :disabled="isCancelPending"
          :loading="isCancelPending"
          @click="emit('cancel')"
        >
          {{ isCancelPending ? '正在取消…' : '取消训练' }}
        </DtButton>
        <DtButton
          v-else
          size="sm"
          icon="play"
          :disabled="isRunBlocked"
          :loading="isStarting"
          @click="emit('run')"
        >
          开始训练
        </DtButton>
      </PermGuard>
    </template>
  </DtToolbar>

  <PipelineScheduleDialog
    :pipeline="scheduleOpen ? pipeline : null"
    @close="scheduleOpen = false"
  />
</template>
