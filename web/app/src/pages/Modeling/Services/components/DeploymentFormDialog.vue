<script setup lang="ts">
/** @fileoverview 修改已发布模型的固定版本与调用配额。 */
import type { ModelDeployment } from '@dt/contracts'
import { DtHelpTip, DtButton, DtInput, DtModal, DtNumberInput } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { useFormDirty } from '@/composables/useFormDirty'
import DeploymentVersionPicker from './DeploymentVersionPicker.vue'

const MAX_ROWS = 1000 // 单次请求最大行数上限
const MAX_RATE = 6000 // 每分钟最大调用次数上限
const props = defineProps<{
  deployment: ModelDeployment
  isBusy: boolean
}>()

const emit = defineEmits<{
  submit: [
    payload: {
      model_version_id: string
      name: string
      max_rows_per_call: number
      rate_limit_per_minute: number
    },
  ]
  close: []
}>()

/** 模型服务编辑表单数据。 */
interface DeploymentForm {
  name: string
  versionId: string
  maxRows: number | undefined
  rateLimit: number | undefined
}

const form = ref<DeploymentForm>({
  name: '',
  versionId: '',
  maxRows: 0,
  rateLimit: 0,
})

const versionReady = ref(false)

/**
 * 判断配额数值是否为允许范围内的正整数。
 * @param value 待校验的配额数值
 * @param max 允许的最大值
 */
function isValidQuota(value: number | undefined, max: number): value is number {
  return (
    value !== undefined && Number.isInteger(value) && value >= 1 && value <= max
  )
}

const maxRowsError = computed(() =>
  isValidQuota(form.value.maxRows, MAX_ROWS)
    ? undefined
    : `请输入 1 至 ${MAX_ROWS} 之间的整数`,
)

const rateLimitError = computed(() =>
  isValidQuota(form.value.rateLimit, MAX_RATE)
    ? undefined
    : `请输入 1 至 ${MAX_RATE} 之间的整数`,
)

const canSubmit = computed(
  () =>
    versionReady.value &&
    form.value.name.trim() !== '' &&
    form.value.versionId !== '' &&
    isValidQuota(form.value.maxRows, MAX_ROWS) &&
    isValidQuota(form.value.rateLimit, MAX_RATE),
)

const dirty = useFormDirty(() => form.value)

/**
 * 按部署当前配置生成表单初始值。
 * @param row 待回填的模型服务记录
 */
function refill(row: ModelDeployment): DeploymentForm {
  return {
    name: row.name,
    versionId: row.model_version_id,
    maxRows: row.max_rows_per_call,
    rateLimit: row.rate_limit_per_minute,
  }
}

watch(
  () => props.deployment,
  () => {
    form.value = refill(props.deployment)
    dirty.markClean()
  },
  { immediate: true, flush: 'post' },
)

/** 校验表单并提交编辑结果。 */
function submit(): void {
  const { maxRows, rateLimit } = form.value
  if (
    props.isBusy ||
    !canSubmit.value ||
    !isValidQuota(maxRows, MAX_ROWS) ||
    !isValidQuota(rateLimit, MAX_RATE)
  ) {
    return
  }
  emit('submit', {
    model_version_id: form.value.versionId,
    name: form.value.name.trim(),
    max_rows_per_call: maxRows,
    rate_limit_per_minute: rateLimit,
  })
}
</script>

<template>
  <DtModal
    :model-value="true"
    title="编辑模型服务"
    width="46rem"
    :dirty="dirty.isDirty.value"
    :prevent-close="props.isBusy"
    @update:model-value="emit('close')"
  >
    <div class="dt-form-grid">
      <DtInput
        :model-value="props.deployment.code"
        label="服务标识"
        hint="已发布入口的固定标识，创建后不可修改"
        disabled
      />
      <DtInput v-model="form.name" label="服务名称" :maxlength="128" required />
      <DeploymentVersionPicker
        v-model="form.versionId"
        class="dt-form-grid__wide"
        :deployment="deployment"
        :disabled="isBusy"
        @ready="versionReady = $event"
      />
      <DtNumberInput
        v-model="form.maxRows"
        label="单次请求行数上限"
        :range="{ min: 1, max: MAX_ROWS }"
        :error="maxRowsError"
        required
        hint="允许范围为 1 至 1000 行。"
      >
        <template #label-extra
          ><DtHelpTip
            label="单次请求行数上限说明"
            text="一次请求可提交的最大数据行数。超出上限时服务将拒绝整个请求，请分批提交。"
        /></template>
      </DtNumberInput>
      <DtNumberInput
        v-model="form.rateLimit"
        label="每分钟调用次数上限"
        :range="{ min: 1, max: MAX_RATE }"
        :error="rateLimitError"
        required
        hint="允许范围为 1 至 6000 次。"
      >
        <template #label-extra
          ><DtHelpTip
            label="每分钟调用次数上限说明"
            text="每个账号在当前服务中单独计数，同一账号的多把 API 密钥共享配额。网关还会按来源 IP 限流。"
        /></template>
      </DtNumberInput>
    </div>
    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="props.isBusy"
        @click="emit('close')"
      >
        取消
      </DtButton>
      <DtButton :disabled="!canSubmit" :loading="props.isBusy" @click="submit">
        保存
      </DtButton>
    </template>
  </DtModal>
</template>
