<script setup lang="ts">
/** @fileoverview 批量开启定时训练的明确配置与已有规则保留策略。 */
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'
import { computed, ref } from 'vue'
import { useAuthStore } from '@/stores/auth'
import type { PipelineBatchScheduleDraft } from '../scripts/pipelineBatchSchedule'

const props = defineProps<{ count: number; isBusy: boolean }>()
const emit = defineEmits<{
  close: []
  stop: []
  submit: [draft: PipelineBatchScheduleDraft]
}>()
const auth = useAuthStore()
const strategy = ref<'preserve' | 'replace'>('preserve')
const interval = ref<number | undefined>(1440)
const autoPublish = ref(false)
const canPublish = computed(() => auth.can([PERMISSION_CODES.modelingPublish]))
const isValid = computed(
  () =>
    interval.value !== undefined &&
    Number.isInteger(interval.value) &&
    interval.value >= 5 &&
    interval.value <= 525600 &&
    (!autoPublish.value || canPublish.value),
)
const options = [
  { value: 'preserve', label: '保留已有设置，仅为未配置的工作流使用下方设置' },
  { value: 'replace', label: '统一使用下方设置' },
]
/**
 * 更新已有定时配置的处理策略。
 * @param value 所选策略标识
 */
function selectStrategy(value: string): void {
  if (value === 'preserve' || value === 'replace') strategy.value = value
}
/** 校验当前批量定时配置并提交。 */
function submit(): void {
  if (
    !isValid.value ||
    props.isBusy ||
    props.count <= 0 ||
    interval.value === undefined ||
    !auth.can([PERMISSION_CODES.modelingRun])
  )
    return
  emit('submit', {
    strategy: strategy.value,
    intervalMinutes: interval.value,
    autoPublish: autoPublish.value,
  })
}
</script>

<template>
  <DtModal
    :model-value="true"
    :title="`为 ${count} 个工作流开启定时训练`"
    width="46rem"
    :close-on-backdrop="!isBusy"
    @update:model-value="!isBusy && emit('close')"
  >
    <div class="flex flex-col gap-4">
      <DtSelect
        :model-value="strategy"
        label="已有定时配置"
        :options="options"
        :disabled="isBusy"
        @update:model-value="selectStrategy"
      />
      <DtNumberInput
        v-model="interval"
        label="训练间隔（分钟）"
        hint="最短 5 分钟；每天训练填写 1440，每周填写 10080。"
        :range="{ min: 5, max: 525600, step: 1 }"
        :disabled="isBusy"
      />
      <DtCheckbox
        v-model="autoPublish"
        label="通过共同验证后自动更新现用模型"
        :disabled="isBusy || !canPublish"
      />
      <DtNotice intent="info">
        {{
          strategy === 'preserve'
            ? '保留已有规则的周期和自动发布设置。已启用且配置一致的规则不重复保存。尚未配置的工作流使用本次设置。'
            : '所选工作流统一使用本次设置的周期和自动发布选项。'
        }}
        保存后将在下一个计划时间启动训练。系统逐项校验并保存工作流，失败时会列出原因。
      </DtNotice>
      <DtNotice v-if="!canPublish" intent="warning"
        >重新启用自动发布规则需要模型发布权限。权限不足时保留原设置。</DtNotice
      >
    </div>
    <template #footer>
      <DtButton v-if="isBusy" variant="ghost" @click="emit('stop')"
        >停止后续操作</DtButton
      >
      <DtButton v-else variant="ghost" intent="neutral" @click="emit('close')"
        >取消</DtButton
      >
      <DtButton
        :disabled="!isValid || count === 0"
        :loading="isBusy"
        @click="submit"
        >保存并开启</DtButton
      >
    </template>
  </DtModal>
</template>
