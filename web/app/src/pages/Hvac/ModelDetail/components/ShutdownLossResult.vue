<script setup lang="ts">
/** @fileoverview 失标预测的预计时刻、来源及数据不可用原因。 */
import type { AcShutdownLoss } from '@dt/contracts'
import { DtNotice } from '@dt/ui'
import { formatDateTime } from '@/utils/datetime'
import { formatMinutes } from '@/features/hvac/modelView'
defineProps<{ result: AcShutdownLoss }>()
const reasons = {
  workflow_unavailable: '当前工况没有可用的关机失标工作流预测。',
  insufficient_samples:
    '同一达标范围和运行组合下，已观测到首次失标的历史样本不足。',
  no_compliance: '关机时刻缺少有效的房间达标范围。',
  incomplete_sources: '房间内有机组缺少可用的分钟数据源。',
  missing_readings:
    '无法核对关机前的房间读数或运行组合。请核对时刻、机组或手动录入读数。',
} as const
</script>
<template>
  <div role="status" class="flex flex-col gap-2">
    <DtNotice v-if="result.is_trend_unavailable" intent="warning">
      停机前完整 5 分钟趋势不可用。<span
        v-if="result.status === 'predicted' && result.sample_count"
        >本次按同组合历史失标样本估计。</span
      >
    </DtNotice>
    <template v-if="result.status === 'predicted'">
      <div
        class="grid gap-3 rounded border border-border-subtle p-3 sm:grid-cols-2"
      >
        <div>
          <p class="m-0 text-xs text-text-secondary">全停至首次失标</p>
          <strong class="text-xl">{{
            formatMinutes(result.predicted_loss_minutes)
          }}</strong>
        </div>
        <div>
          <p class="m-0 text-xs text-text-secondary">预计首次失标时刻</p>
          <strong>{{
            formatDateTime(result.predicted_loss_at ?? null)
          }}</strong>
        </div>
      </div>
      <p class="m-0 break-all text-sm text-text-secondary">
        {{
          result.workflow_model_version_id
            ? '工作流版本 · ' + result.workflow_model_version_id
            : result.sample_count
              ? '预测来源 · 同组合历史失标观测'
              : '关机时房间已超出达标范围'
        }}
      </p>
    </template>
    <DtNotice v-else intent="warning">{{ reasons[result.status] }}</DtNotice>
    <p class="m-0 text-xs text-text-secondary">
      关机时刻 {{ formatDateTime(result.shutdown_at)
      }}<span
        v-if="
          !result.workflow_model_version_id &&
          (result.sample_count || result.status === 'insufficient_samples')
        "
      >
        · 已观测的同组合失标样本 {{ result.sample_count ?? 0 }} 条</span
      >
    </p>
  </div>
</template>
