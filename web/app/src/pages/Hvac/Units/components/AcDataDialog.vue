<script setup lang="ts">
/** @fileoverview 配置单台空调的外部数据源绑定与各指标季节达标范围的弹窗。 */
import { computed, watch } from 'vue'
import type { AcUnit } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtSpinner,
  useConfirm,
  useToast,
} from '@dt/ui'

import AcLimitRanges from './AcLimitRanges.vue'

import { implausibleWarnings } from '../scripts/acLimitForm'
import { useAcDataConfig } from '../scripts/useAcDataConfig'

const props = defineProps<{
  modelValue: boolean
  unit: AcUnit | null
}>()

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const toast = useToast()
const confirm = useConfirm()
const config = useAcDataConfig(() => props.unit?.id ?? '')

const title = computed(() =>
  props.unit === null ? '数据与达标' : `数据与达标 · ${props.unit.serial}`,
)
const hasDatasetChoice = computed(() => config.datasetOptions.value.length > 1)
const warnings = computed(() => [
  ...implausibleWarnings(config.rows.value).map(
    (warning) => `非冬季：${warning}`,
  ),
  ...(config.winter.value.isEnabled
    ? implausibleWarnings(config.winter.value.rows).map(
        (warning) => `冬季：${warning}`,
      )
    : []),
])

watch(
  () => [props.modelValue, props.unit?.id] as const,
  ([open]) => {
    if (open && props.unit !== null) void config.load()
  },
  { immediate: true },
)

/** 保存当前空调的数据源对象绑定。 */
async function onSaveBinding(): Promise<void> {
  if (await config.saveBinding()) toast.success('数据源已绑定')
}

/** 确认并解除当前空调的数据源对象绑定。 */
async function onRemoveBinding(): Promise<void> {
  const confirmed = await confirm.ask({
    title: '解除绑定',
    message: `解除绑定后，该空调将无法读取「${config.dataset.value?.name ?? ''}」的数据。已保存的达标范围不受影响。`,
    confirmText: '解除绑定',
    danger: true,
  })
  if (!confirmed) return
  if (await config.removeBinding()) toast.success('绑定已解除')
}

/** 保存当前空调的季节达标范围配置。 */
async function onSaveLimits(): Promise<void> {
  if (await config.saveLimits()) toast.success('季节达标范围已保存')
}
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :title="title"
    description="数据源和达标范围分别保存。"
    width="52rem"
    :dirty="config.isDirty.value"
    :prevent-close="config.busy.value"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex flex-col gap-4">
      <DtSpinner v-if="config.loading.value" label="正在读取当前配置" />

      <section class="flex flex-col gap-3">
        <h3 class="text-base font-semibold">数据源绑定</h3>
        <DtSelect
          v-if="hasDatasetChoice"
          :model-value="config.datasetKey.value"
          label="数据集"
          :options="config.datasetOptions.value"
          @update:model-value="config.selectDataset($event)"
        />
        <p v-else-if="config.dataset.value" class="text-xs text-text-secondary">
          {{ config.dataset.value.name }} ——
          {{ config.dataset.value.description }}
        </p>
        <div class="flex flex-wrap items-end gap-3">
          <DtSelect
            v-model="config.sourceObject.value"
            label="数据源对象"
            :disabled="config.loading.value || config.loadingObjects.value"
            :options="config.objectOptions.value"
            :display="{
              placeholder: config.loadingObjects.value
                ? '正在加载外部数据源对象…'
                : '请选择外部数据源对象',
              emptyText: '外部数据库中暂无列结构匹配的数据源对象',
            }"
            :error="config.objectsError.value ?? undefined"
            class="min-w-0 flex-1"
          />
          <div class="flex shrink-0 items-center gap-2">
            <DtButton
              size="sm"
              :loading="config.busy.value"
              :disabled="
                config.loading.value || config.sourceObject.value === ''
              "
              variant="outline"
              @click="onSaveBinding"
            >
              保存绑定
            </DtButton>
            <DtButton
              v-if="config.boundObject.value !== ''"
              size="sm"
              variant="ghost"
              intent="danger"
              :loading="config.busy.value"
              :disabled="config.loading.value"
              @click="onRemoveBinding"
            >
              解除绑定
            </DtButton>
          </div>
        </div>
        <div v-if="config.objectsError.value">
          <DtButton
            size="sm"
            variant="ghost"
            :loading="config.loadingObjects.value"
            @click="config.reloadObjects()"
          >
            重试
          </DtButton>
        </div>
      </section>

      <section class="flex flex-col gap-3">
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-4"
        >
          <h3 class="text-base font-semibold">达标范围</h3>
          <DtCheckbox
            v-model="config.winter.value.isEnabled"
            :disabled="config.loading.value"
            label="配置冬季时间"
          />
        </div>
        <p class="text-xs text-text-secondary">
          {{
            config.winter.value.isEnabled
              ? '冬季日期按业务时区每年重复，包含起止日，支持跨年。'
              : '全年使用非冬季达标范围。'
          }}
        </p>
        <div
          v-if="config.winter.value.isEnabled"
          class="grid grid-cols-2 gap-3"
        >
          <DtInput
            v-model="config.winter.value.start"
            label="冬季开始（月-日）"
            placeholder="如 11-15"
            size="sm"
          />
          <DtInput
            v-model="config.winter.value.end"
            label="冬季结束（月-日）"
            placeholder="如 03-15"
            size="sm"
          />
        </div>
        <div
          class="grid gap-3"
          :class="{ 'grid-cols-2': config.winter.value.isEnabled }"
        >
          <section
            class="grid min-w-0 gap-2 rounded-md border border-border-subtle bg-surface-sunken p-3"
          >
            <h4 class="m-0 text-sm font-medium">非冬季达标范围</h4>
            <AcLimitRanges
              :rows="config.rows.value"
              season="非冬季"
              @update:rows="config.rows.value = $event"
            />
          </section>
          <section
            v-if="config.winter.value.isEnabled"
            class="grid min-w-0 gap-2 rounded-md border border-border-subtle bg-surface-sunken p-3"
          >
            <h4 class="m-0 text-sm font-medium">冬季达标范围</h4>
            <AcLimitRanges
              :rows="config.winter.value.rows"
              season="冬季"
              @update:rows="config.winter.value.rows = $event"
            />
          </section>
        </div>
        <template v-if="config.winter.value.isEnabled">
          <p class="text-xs text-text-secondary">
            两季的温度、湿度上下限都必须填写。
          </p>
        </template>
        <p v-else class="text-xs text-text-secondary">留空表示该侧不限制。</p>
        <p
          v-if="config.effectiveSeason.value"
          class="text-xs text-text-secondary"
        >
          当前已保存的规则采用：{{ config.effectiveSeason.value }}
        </p>
        <DtNotice intent="info"
          >修改日期或范围后，该房间需要重新抽取开机事件，再重新训练模型。</DtNotice
        >
        <DtNotice v-for="text in warnings" :key="text" intent="warning">
          {{ text }}
        </DtNotice>
        <DtNotice v-if="config.rows.value.length === 0" intent="info">
          当前数据集暂无支持配置达标范围的指标。
        </DtNotice>
      </section>

      <DtNotice v-if="config.error.value" intent="danger">
        {{ config.error.value }}
      </DtNotice>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="config.busy.value"
        @click="emit('update:modelValue', false)"
      >
        关闭
      </DtButton>
      <DtButton
        :loading="config.busy.value"
        :disabled="config.loading.value"
        @click="onSaveLimits"
        >保存达标范围</DtButton
      >
    </template>
  </DtModal>
</template>
