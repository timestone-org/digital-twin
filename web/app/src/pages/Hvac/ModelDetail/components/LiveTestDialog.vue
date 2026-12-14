<script setup lang="ts">
/**
 * @fileoverview 实时测试：按房间当下的实时工况，比较各个开机组合要等多久。
 *
 * ⚠ 打开即取数即推荐，用户不用点第二次——这是这个弹窗存在的全部意义。
 * ⚠ 结论在上、依据在下；但读数的新鲜度是结论的**有效性前提**，所以「陈旧 /
 * 缺数 / 用的是旧工件」提成顶部的提示，逐台读数留在下面供核对。
 * ⚠ 两颗动作键语义不同不许合并：footer 那颗重新取数，调整区那颗不取数。
 */
import { computed, watch } from 'vue'
import type { AcModel, AcUnitReadingValues } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSkeleton,
  DtSpinner,
} from '@dt/ui'

import ComplianceSummary from '@/features/hvac/ComplianceSummary.vue'
import { liveTestNotices } from '@/features/hvac/liveTest'
import { isModelBusy } from '@/features/hvac/modelView'
import { formatTimeAt } from '@/utils/datetime'
import CombinationResults from './CombinationResults.vue'
import LiveReadingsTable from './LiveReadingsTable.vue'
import { useLiveTest } from '../scripts/useLiveTest'

const props = defineProps<{ open: boolean; model: AcModel | null }>()

const emit = defineEmits<{ close: []; retrain: [] }>()

const live = useLiveTest(() => props.model)

watch(
  () => props.open,
  (open) => (open ? live.start() : live.stop()),
  { immediate: true },
)

const notices = computed(() =>
  liveTestNotices({
    isRetraining:
      props.model !== null &&
      isModelBusy(props.model) &&
      props.model.trained_at !== null,
    isLastTrainingFailed:
      props.model?.status === 'failed' && props.model.trained_at !== null,
    isModelRetrained: live.isModelRetrained.value,
    resultEdited: live.resultEdited.value,
    resultBlind: live.result.value !== null && live.resultBlind.value,
    staleCount: live.staleCount.value,
    staleMinutes: live.staleMinutes.value,
    missingCount: live.missingCount.value,
    allMissing: live.allMissing.value,
  }),
)

const asOfText = computed(() => {
  const got = live.readings.value
  if (live.manualAt.value)
    return `人工录入 · 试算基准 ${formatTimeAt(live.manualAt.value)}`
  if (got === null) return ''
  return `取数于 ${formatTimeAt(got.as_of)} · 回看 ${got.lookback_minutes} 分钟`
})

/** 结论区有话可说才渲染标题，免得 E1 下杵一个空的「组合建议」。 */
const hasVerdict = computed(
  () =>
    live.recommending.value ||
    live.recommendProblem.value !== null ||
    live.result.value !== null,
)

function onEdit(
  serial: string,
  key: keyof AcUnitReadingValues,
  value: number | null,
): void {
  const current = live.draft.value[serial]
  if (current === undefined) return
  live.draft.value = {
    ...live.draft.value,
    [serial]: { ...current, [key]: value },
  }
}
</script>

<template>
  <DtModal
    :model-value="props.open"
    :title="'开机组合推荐 · ' + (props.model?.room.name ?? '房间')"
    description="根据房间实时工况，比较不同开机组合的预计达标时长。"
    width="66rem"
    @update:model-value="emit('close')"
  >
    <div class="flex flex-col gap-3">
      <template v-if="live.loadingReadings.value">
        <p class="flex items-center gap-2 text-xs text-text-secondary">
          <DtSpinner :size="14" />
          正在读取实时工况…
        </p>
        <DtSkeleton :lines="6" />
      </template>

      <template v-else>
        <RouterLink
          v-if="live.result.value?.selection_model_id"
          class="text-sm text-accent-on-surface"
          :to="`/hvac/models/${live.result.value.selection_model_id}`"
          >查看本次自动选用的模型</RouterLink
        >
        <ComplianceSummary :items="live.result.value?.compliance ?? []" />
        <DtNotice
          v-for="notice in notices"
          :key="notice.id"
          :intent="notice.intent"
        >
          {{ notice.text }}
        </DtNotice>

        <!-- E1 / E3：取数失败。⚠ 明说不会拿旧数据顶上 -->
        <DtNotice v-if="live.readingsProblem.value" intent="danger">
          {{
            live.readingsProblem.value.kind === 'unavailable'
              ? '实时数据源暂不可用，无法获取当前工况。系统不会使用历史读数替代实时数据。'
              : live.readingsProblem.value.message
          }}
          <span class="ml-2 inline-flex gap-2">
            <DtButton variant="outline" size="sm" @click="live.reload()">
              重试
            </DtButton>
            <DtButton
              v-if="!live.manualAt.value"
              size="sm"
              variant="outline"
              @click="live.startManual()"
            >
              录入现场读数
            </DtButton>
            <DtButton
              v-if="!live.manualAt.value"
              variant="ghost"
              intent="neutral"
              size="sm"
              @click="live.recommend()"
            >
              仍要按未知条件试算
            </DtButton>
          </span>
        </DtNotice>

        <DtNotice v-if="live.manualError.value" intent="warning">{{
          live.manualError.value
        }}</DtNotice>

        <!-- E2：房间没绑机组，到此为止 -->
        <DtNotice v-if="live.hasNoUnits.value" intent="warning">
          当前房间未绑定空调，无法获取工况。请先在空调台账中将空调分配至该房间。
        </DtNotice>

        <template v-else>
          <!-- W1：窗内一台都没读到，不自动推荐 -->
          <DtNotice
            v-if="live.allMissing.value && live.result.value === null"
            intent="warning"
          >
            回看 {{ live.readings.value?.lookback_minutes ?? 15 }}
            分钟内无读数。请核实空调是否已停机或数据采集是否中断。
            <DtButton
              class="ml-2"
              variant="ghost"
              intent="neutral"
              size="sm"
              @click="live.recommend()"
            >
              仍要按未知条件试算
            </DtButton>
          </DtNotice>

          <DtNotice v-if="live.onlyExternal.value" intent="warning">
            本次采样缺少房间温湿度，已有的外部条件可用于试算。
            <DtButton
              v-if="!live.result.value"
              size="sm"
              :disabled="live.recommending.value"
              @click="live.recommend()"
            >
              按现有读数试算
            </DtButton>
          </DtNotice>
          <DtNotice
            v-if="live.units.value.some((unit) => unit.is_running === true)"
            intent="info"
          >
            房间已有机组运行。下方时间按当前读数模拟一次冷启动，从开机时刻算起。
          </DtNotice>

          <CombinationResults
            v-if="hasVerdict"
            :model="model"
            :live="live"
            @retrain="emit('retrain')"
          />

          <section
            v-if="live.readings.value || live.manualAt.value"
            class="flex min-w-0 flex-col gap-3 border-t border-border-subtle pt-3"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="m-0 text-sm font-semibold">机组读数</h3>
              <p class="m-0 text-xs text-text-secondary">{{ asOfText }}</p>
            </div>
            <LiveReadingsTable
              :units="live.units.value"
              :as-of="live.readings.value?.as_of ?? live.manualAt.value ?? ''"
              :now="live.now.value"
              :draft="live.draft.value"
              :is-tuning="live.isTuning.value"
              @edit="onEdit"
            />
            <div class="flex flex-wrap items-end gap-4">
              <DtNumberInput
                v-model="live.idleMinutes.value"
                class="w-52"
                label="全停时长（分钟，可空）"
                size="sm"
                :steppers="false"
                :range="{ min: 0, max: 100000 }"
              />
              <DtCheckbox
                v-if="!live.manualAt.value"
                :model-value="live.isTuning.value"
                class="min-h-8"
                label="手动微调读数"
                @update:model-value="live.setTuning($event)"
              />
              <DtButton
                variant="outline"
                size="sm"
                :disabled="!live.canRecompute.value || live.recommending.value"
                :title="
                  live.canRecompute.value
                    ? undefined
                    : '改动全停时长或读数后可用'
                "
                class="ml-auto"
                @click="live.recommend()"
              >
                {{
                  live.manualAt.value ? '按录入条件试算' : '按调整后条件重算'
                }}
              </DtButton>
            </div>
          </section>
        </template>
      </template>
    </div>

    <template #footer>
      <DtButton variant="ghost" intent="neutral" @click="emit('close')">
        关闭
      </DtButton>
      <!-- ⚠ 图标注册表里没有 refresh/reload，刷新键只用文字 -->
      <DtButton
        v-if="!live.hasNoUnits.value"
        intent="primary"
        :loading="live.loadingReadings.value || live.recommending.value"
        @click="live.reload()"
      >
        重新取数并推荐
      </DtButton>
    </template>
  </DtModal>
</template>
