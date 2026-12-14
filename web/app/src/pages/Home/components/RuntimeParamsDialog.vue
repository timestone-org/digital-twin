<script setup lang="ts">
/**
 * @fileoverview 大屏推送的三项运行旋钮：读有效值、整组写覆盖值、整组恢复默认。
 *
 * ⚠ 「恢复默认」是**删掉覆盖行**，此后这几项重新跟随环境变量——不是写回一份
 * 硬编码默认值。文案说错会让运维以为改完就再也回不到 .env 的取值了。
 * ⚠ 每项都把 `envName` 显示出来：改完要对着 .env 复核的人需要这个名字。
 */
import { computed, onUnmounted, ref, watch } from 'vue'
import {
  DtHelpTip,
  DtButton,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtPageState,
  DtTag,
  useConfirm,
  useToast,
} from '@dt/ui'
import type { DtNumberRange, RuntimeParamItem } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'

import {
  listRuntimeParams,
  resetRuntimeParams,
  saveRuntimeParams,
} from '@/api/runtimeParams'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from '@/stores/auth'

interface ParamField {
  key: string
  label: string
  hint: string
  unit: string
  range: DtNumberRange
}

/**
 * 三项旋钮的呈现登记。键与后端 `apps/runtime_params/catalog.py` 逐字一致——
 * 对不上的项这里不画，不会静默提交一个后端不认的键。
 */
const DASHBOARD_PARAM_FIELDS: readonly ParamField[] = [
  {
    key: 'publish_window_ms',
    label: '推送合并窗口',
    hint: '窗口内的点位变更会合并推送。延长窗口可减少推送次数，但会增加显示延迟。',
    unit: 'ms',
    range: { min: 100, step: 100, precision: 0 },
  },
  {
    key: 'publish_max_items',
    label: '单帧最多点位数',
    hint: '限制每次推送包含的点位数量。超出上限的点位将在后续帧中推送。',
    unit: '个',
    range: { min: 1, step: 10, precision: 0 },
  },
  {
    key: 'publish_reconcile_interval_s',
    label: '订阅对账间隔',
    hint: '系统按此间隔核对实际订阅与所需订阅，补充缺失项并移除多余项。',
    unit: 's',
    range: { min: 0.1, step: 0.5, precision: 1 },
  },
]

/** 出参的 `value` 是 unknown，非数字的项按「没有取值」处理，不塞一个假默认值。 */
function toDraft(rows: readonly RuntimeParamItem[]): Record<string, number> {
  const next: Record<string, number> = {}
  for (const row of rows) {
    if (typeof row.value === 'number') next[row.key] = row.value
  }
  return next
}

const props = defineProps<{ open: boolean }>()

const emit = defineEmits<{ 'update:open': [open: boolean] }>()

const confirm = useConfirm()
const toast = useToast()
// 读放行给 dashboard:view，写要 dashboard:edit：没有就只读，不画写按钮
const canEdit = computed(() =>
  useAuthStore().can([PERMISSION_CODES.dashboardEdit]),
)

const items = ref<RuntimeParamItem[]>([])
const draft = ref<Record<string, number>>({})
const loading = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const raced = useRacedFetch()
let disposed = false

/** 登记表与后端目录取交集：后端没回的项不画，回了但没登记的项不认。 */
const fields = computed(() =>
  DASHBOARD_PARAM_FIELDS.flatMap((field) => {
    const item = items.value.find((row) => row.key === field.key)
    return item === undefined ? [] : [{ ...field, item }]
  }),
)

function absorb(rows: RuntimeParamItem[]): void {
  items.value = rows
  draft.value = toDraft(rows)
}

function reason(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback
}

/** 清空输入框不当成「设成 0」：不回写，数字框会自己滚回上一个合法值。 */
function onParam(key: string, value: number | undefined): void {
  if (value === undefined) return
  draft.value = { ...draft.value, [key]: value }
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  await raced.run(() => listRuntimeParams('dashboard'), {
    ok: (rows) => {
      if (!disposed) absorb(rows)
    },
    fail: (caught) => {
      if (!disposed) error.value = reason(caught, '读取运行参数失败')
    },
    settled: () => {
      if (!disposed) loading.value = false
    },
  })
}

watch(
  () => props.open,
  (open) => {
    if (open) void load()
  },
  { immediate: true },
)

// 弹窗开着时被卸载，在途那次回来仍会写一个已经不在的状态
onUnmounted(() => {
  disposed = true
})

async function save(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    absorb(await saveRuntimeParams('dashboard', draft.value))
    toast.success('已保存，新的取值立刻生效')
  } catch (caught) {
    toast.error(reason(caught, '保存失败'))
  } finally {
    busy.value = false
  }
}

async function reset(): Promise<void> {
  if (busy.value) return
  const agreed = await confirm.ask({
    title: '恢复默认',
    message:
      '恢复默认将清除本组自定义设置，重新使用服务端环境变量中的值。该操作将影响所有用户。',
    confirmText: '恢复默认',
    danger: true,
  })
  if (!agreed) return
  busy.value = true
  try {
    absorb(await resetRuntimeParams('dashboard'))
    toast.success('运行参数已恢复为环境变量指定的默认值')
  } catch (caught) {
    toast.error(reason(caught, '恢复默认失败'))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="open"
    title="大屏运行参数"
    description="运行参数控制大屏数据推送，保存后对所有用户生效。"
    width="42rem"
    :close-on-backdrop="!busy"
    @update:model-value="emit('update:open', $event)"
  >
    <DtPageState
      :loading="loading"
      :error="error"
      :empty="fields.length === 0"
      empty-icon="settings"
      empty-title="暂无可配置参数"
      @retry="load"
    >
      <div class="flex flex-col gap-4">
        <DtNotice v-if="!canEdit" intent="warning" icon="alert-triangle">
          只读：修改运行参数需要「大屏编辑」权限。
        </DtNotice>
        <DtNotice icon="circle-question">
          环境变量提供默认值。选择「恢复默认」会清除自定义设置，重新使用服务端环境变量中的值。
        </DtNotice>

        <div v-for="field in fields" :key="field.key" class="dt-param">
          <DtNumberInput
            :model-value="draft[field.key]"
            :label="field.label"
            :unit="field.unit"
            :range="field.range"
            :disabled="busy || !canEdit"
            @update:model-value="onParam(field.key, $event)"
          >
            <template #label-extra
              ><DtHelpTip :label="`${field.label}说明`" :text="field.hint"
            /></template>
          </DtNumberInput>
          <p class="dt-param__env">
            <DtTag size="sm" mono>{{ field.item.envName }}</DtTag>
            <DtTag v-if="field.item.overridden" size="sm" intent="warning">
              已覆盖
            </DtTag>
            <span v-else class="text-text-disabled">跟随环境变量</span>
          </p>
        </div>
      </div>
    </DtPageState>

    <template #footer>
      <DtButton
        v-if="canEdit"
        variant="ghost"
        :disabled="busy || loading"
        @click="reset"
      >
        恢复默认
      </DtButton>
      <DtButton
        variant="ghost"
        :disabled="busy"
        @click="emit('update:open', false)"
      >
        关闭
      </DtButton>
      <DtButton
        v-if="canEdit"
        icon="save"
        :loading="busy"
        :disabled="loading || fields.length === 0"
        @click="save"
      >
        保存
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-param {
  display: flex;
  flex-direction: column;
  gap: 6px;

  &__env {
    display: flex;
    gap: 8px;
    align-items: center;
    margin: 0;
    font-size: var(--font-size-caption);
  }
}
</style>
