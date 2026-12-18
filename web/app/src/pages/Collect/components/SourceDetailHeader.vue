<script setup lang="ts">
/**
 * @fileoverview 选中数据源的详情头：名称 / 状态徽标 / 端点与描述 / 操作按钮 /
 * 元信息行。
 *
 * ⚠ 「连接 / 断开」按钮改的是 `is_enabled`（采集器按计划自动收敛），旁边的
 * 状态徽标显示最后上报的运行态，停用时标出历史状态。
 */
import { computed, ref } from 'vue'
import type { CollectSource } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtCard, DtIcon, DtTag } from '@dt/ui'

import { useCompactNavigation } from '@/composables/useCompactNavigation'
import PermGuard from '@/components/PermGuard.vue'
import { formatDateTime } from '@/utils/datetime'
import { formatS7Summary } from '../scripts/s7Options'
import { errorSummary, missingPoints } from '../scripts/sourceState'
import type { SourceBusyAction } from '../scripts/useSourceOps'
import SourceStateTag from './SourceStateTag.vue'

const props = defineProps<{
  source: CollectSource
  /** 在跑的那个动作：它的按钮转圈，另一个暂不可点；空闲为 null。 */
  busy: SourceBusyAction | null
  /** 列表刷新进行中。 */
  refreshing: boolean
}>()

defineEmits<{
  connect: []
  disconnect: []
  test: []
  refresh: []
  edit: []
  remove: []
}>()

const compact = useCompactNavigation(() => 1440)
const expanded = ref(false)
const details = computed(() => !compact.value || expanded.value)
const historical = computed(
  () => !props.source.is_enabled && props.source.runtime.updated_at !== null,
)
const reason = computed(() =>
  historical.value ? null : errorSummary(props.source.runtime),
)

/** 配了却没订上的点位差额；对得上是 null。 */
const missingGap = computed(() =>
  historical.value
    ? null
    : missingPoints(props.source.point_count, props.source.runtime),
)

const stateUpdatedAt = computed(() =>
  formatDateTime(props.source.runtime.updated_at, ''),
)
</script>

<template>
  <DtCard :padding="compact ? 'sm' : 'md'">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2.5">
          <h2
            class="m-0 truncate text-lg font-semibold"
            data-test="active-source-name"
          >
            {{ source.name }}
          </h2>
          <SourceStateTag
            :runtime="source.runtime"
            :is-enabled="source.is_enabled"
          />
          <DtTag v-if="details" mono size="sm">{{ source.code }}</DtTag>
          <DtTag v-if="details && source.protocol === 's7'" size="sm">
            {{ formatS7Summary(source.options_json) }}
          </DtTag>
          <DtButton
            v-if="compact"
            size="sm"
            variant="ghost"
            :aria-expanded="expanded"
            @click="expanded = !expanded"
            >{{ expanded ? '收起详情' : '数据源详情' }}</DtButton
          >
        </div>
        <p
          v-if="details"
          class="mt-1 truncate font-mono text-xs text-text-secondary"
          :title="source.endpoint"
        >
          {{ source.endpoint }}
        </p>
        <p
          v-if="details && source.description"
          class="mt-1 truncate text-xs text-text-secondary"
        >
          {{ source.description }}
        </p>
      </div>

      <div v-if="details" class="flex shrink-0 flex-wrap items-center gap-2">
        <!-- 连接/断开 = 启停采集配置，采集器按计划自动收敛；
             与「编辑/删除配置」同为 collect:manage -->
        <PermGuard :codes="[PERMISSION_CODES.collectManage]">
          <DtButton
            v-if="!source.is_enabled"
            size="sm"
            icon="power"
            :loading="busy === 'toggle'"
            :disabled="busy !== null"
            data-test="connect-source"
            @click="$emit('connect')"
          >
            连接
          </DtButton>
          <DtButton
            v-else
            variant="outline"
            size="sm"
            icon="power-off"
            :loading="busy === 'toggle'"
            :disabled="busy !== null"
            data-test="disconnect-source"
            @click="$emit('disconnect')"
          >
            断开
          </DtButton>
        </PermGuard>
        <!-- 连通性测试会走命令总线让采集进程真连一次现场 -->
        <PermGuard :codes="[PERMISSION_CODES.collectOperate]">
          <DtButton
            variant="ghost"
            size="sm"
            icon="activity"
            :loading="busy === 'test'"
            :disabled="busy !== null"
            @click="$emit('test')"
          >
            连通性测试
          </DtButton>
        </PermGuard>
        <!-- 刷新状态是纯读，不设门禁 -->
        <DtButton
          variant="ghost"
          size="sm"
          icon="refresh-cw"
          aria-label="刷新连接状态"
          :loading="refreshing"
          @click="$emit('refresh')"
        />
        <PermGuard :codes="[PERMISSION_CODES.collectManage]">
          <DtButton
            variant="ghost"
            size="sm"
            icon="pencil"
            aria-label="编辑"
            @click="$emit('edit')"
          />
          <DtButton
            variant="ghost"
            size="sm"
            intent="danger"
            icon="trash"
            aria-label="删除"
            @click="$emit('remove')"
          />
        </PermGuard>
      </div>
    </div>

    <!-- 元信息行 -->
    <div
      v-if="details || reason || missingGap !== null"
      class="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-border-subtle pt-3 text-xs"
    >
      <span class="text-text-secondary">
        读取方式
        <span class="text-text-primary">
          {{
            source.read_mode === 'poll'
              ? `轮询 ${source.poll_interval_ms}ms`
              : '订阅（按点位采样间隔）'
          }}
        </span>
      </span>
      <span v-if="source.username" class="text-text-secondary">
        账户 <span class="text-text-primary">{{ source.username }}</span>
      </span>
      <span class="text-text-secondary">
        {{
          historical
            ? '上次上报点位'
            : source.read_mode === 'poll'
              ? '采集点位'
              : '订阅点位'
        }}
        <span class="text-text-primary">
          {{ source.runtime.point_count }} / {{ source.point_count }}
        </span>
      </span>
      <span v-if="missingGap !== null" class="text-state-warning">
        {{ missingGap }} 个没订上
      </span>
      <span v-if="stateUpdatedAt" class="text-text-secondary">
        连接状态上报于
        <span class="text-text-primary">{{ stateUpdatedAt }}</span>
      </span>
      <span
        v-if="reason"
        class="flex items-center gap-1 text-state-danger"
        :title="reason"
      >
        <DtIcon name="alert-circle" :size="13" />
        <span class="max-w-[18rem] truncate">{{ reason }}</span>
      </span>
    </div>
  </DtCard>
</template>
