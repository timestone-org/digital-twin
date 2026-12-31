<script setup lang="ts">
/** @fileoverview 运行参数编辑弹窗，支持按分组读取参数、修改保存与恢复默认。 */
import { computed, onUnmounted, ref, watch } from 'vue'
import type { RuntimeParamItem, RuntimeParamSection } from '@dt/contracts'
import {
  DtButton,
  DtModal,
  DtNotice,
  DtPageState,
  useConfirm,
  useToast,
} from '@dt/ui'

import {
  listRuntimeParams,
  resetRuntimeParams,
  saveRuntimeParams,
} from '@/api/runtimeParams'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from '@/stores/auth'
import { DANGER_TEXT, isDangerousChange } from '../scripts/runtimeParamsMeta'
import DangerConfirmPanel from './DangerConfirmPanel.vue'
import RuntimeParamRow from './RuntimeParamRow.vue'

const props = defineProps<{
  modelValue: boolean
  section: RuntimeParamSection
  title: string
  intro: string
  focusKey?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const toast = useToast()
const confirm = useConfirm()
const auth = useAuthStore()
const raced = useRacedFetch()
const canWrite = computed(() => {
  const codes = [...new Set(items.value.map((one) => one.writeCode))]
  return codes.length > 0 && auth.can(codes, 'all')
})

const items = ref<RuntimeParamItem[]>([])
const draft = ref<Record<string, number | boolean | string>>({})
const loading = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const savedTiers = ref<Set<string>>(new Set())
const pendingDanger = ref<string[]>([])
let disposed = false

const dangerMessages = computed(() =>
  pendingDanger.value.map((key) => {
    const item = items.value.find((one) => one.key === key)
    return `「${item?.label ?? key}」${DANGER_TEXT[item?.danger ?? 'off']}`
  }),
)

const changed = computed(() =>
  items.value.filter((item) => draft.value[item.key] !== item.value),
)
const ordered = computed(() =>
  props.focusKey
    ? [...items.value].sort(
        (a, b) =>
          Number(b.key === props.focusKey) - Number(a.key === props.focusKey),
      )
    : items.value,
)
const dirty = computed(() => changed.value.length > 0)
const hasPendingDanger = computed(() => pendingDanger.value.length > 0)

/**
 * 同步加载或保存后的参数列表并重置草稿与待确认状态。
 * @param rows 最新的运行参数列表
 */
function absorb(rows: RuntimeParamItem[]): void {
  items.value = rows
  const next: Record<string, number | boolean | string> = {}
  for (const row of rows) next[row.key] = row.value
  draft.value = next
  pendingDanger.value = []
}

/**
 * 提取异常错误信息，缺失时回退到默认文案。
 * @param caught 捕获的异常对象
 * @param fallback 默认错误提示文案
 */
function reason(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback
}

/** 拉取当前分组的运行参数列表。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = null
  savedTiers.value = new Set()
  await raced.run((signal) => listRuntimeParams(props.section, signal), {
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
  () => props.modelValue,
  (open) => {
    if (open) void load()
  },
  { immediate: true },
)

onUnmounted(() => {
  disposed = true
  raced.cancel()
})

/** 筛选当前已修改且属于危险变更方向的参数键名。 */
function dangerousKeys(): string[] {
  return changed.value
    .filter((item) => {
      const next = draft.value[item.key]
      return (
        next !== undefined && isDangerousChange(item.danger, item.value, next)
      )
    })
    .map((item) => item.key)
}

/** 触发保存流程，存在危险变更时先进入二次确认。 */
function askSave(): void {
  const dangerous = dangerousKeys()
  if (dangerous.length > 0) {
    pendingDanger.value = dangerous
    return
  }
  void commit()
}

/** 确认危险变更并提交保存请求。 */
function confirmSave(): void {
  pendingDanger.value = []
  void commit()
}

/** 取消当前危险变更确认。 */
function cancelConfirm(): void {
  pendingDanger.value = []
}

/** 将已修改的参数值提交保存至服务端。 */
async function commit(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const values: Record<string, number | boolean | string> = {}
    const tiers = new Set<string>()
    for (const item of changed.value) {
      const next = draft.value[item.key]
      if (next === undefined) continue
      values[item.key] = next
      tiers.add(item.tier)
    }
    absorb(await saveRuntimeParams(props.section, values))
    savedTiers.value = tiers
    toast.success('已保存')
  } catch (caught) {
    toast.error(reason(caught, '保存失败'))
  } finally {
    busy.value = false
  }
}

/** 经用户确认后将当前分组参数恢复为环境默认值。 */
async function reset(): Promise<void> {
  if (busy.value) return
  const agreed = await confirm.ask({
    title: '恢复默认',
    message:
      '恢复默认将清除本组自定义值，重新使用服务端环境变量中的设置。' +
      '请核对默认值。若默认设置启用了已关闭的功能，该功能也将恢复运行。',
    confirmText: '恢复默认',
    danger: true,
  })
  if (!agreed) return
  busy.value = true
  try {
    const tiers = new Set(
      items.value.filter((item) => item.overridden).map((item) => item.tier),
    )
    absorb(await resetRuntimeParams(props.section))
    savedTiers.value = tiers
    toast.success('运行参数已恢复为环境变量指定的默认值')
  } catch (caught) {
    toast.error(reason(caught, '恢复默认失败'))
  } finally {
    busy.value = false
  }
}

/**
 * 更新指定参数在草稿中的取值。
 * @param key 参数键名
 * @param value 新的参数取值
 */
function onChange(key: string, value: number | boolean | string): void {
  draft.value = { ...draft.value, [key]: value }
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :title="title"
    width="48rem"
    :dirty="dirty"
    :prevent-close="busy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <DtPageState
      :loading="loading"
      :error="error"
      :empty="!loading && error === null && items.length === 0"
      empty-icon="settings"
      empty-title="暂无可配置参数"
      @retry="load"
    >
      <div class="flex flex-col gap-4">
        <DtNotice icon="circle-question">{{ intro }}</DtNotice>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <RuntimeParamRow
            v-for="item in ordered"
            :key="item.key"
            :class="{
              'border-accent-primary ring-1 ring-accent-primary':
                item.key === focusKey,
            }"
            :data-focused="item.key === focusKey ? 'true' : undefined"
            :item="item"
            :draft="draft[item.key]"
            :disabled="!canWrite || busy"
            @change="onChange(item.key, $event)"
          />
        </div>

        <DtNotice
          v-if="savedTiers.has('reconnect')"
          intent="warning"
          icon="alert-triangle"
          data-test="reconnect-notice"
        >
          参数已保存，将在各数据源下次重连时生效。
          如需立即生效，请先断开对应数据源，再重新连接。
        </DtNotice>
        <DtNotice
          v-if="savedTiers.has('restart')"
          intent="warning"
          icon="alert-triangle"
          data-test="restart-notice"
        >
          参数已保存，将在对应服务进程下次启动时生效。
        </DtNotice>

        <DangerConfirmPanel
          v-if="hasPendingDanger"
          :messages="dangerMessages"
          @cancel="cancelConfirm"
          @confirm="confirmSave"
        />
      </div>
    </DtPageState>

    <template #footer>
      <DtButton
        v-if="canWrite"
        variant="ghost"
        intent="danger"
        :disabled="busy || loading"
        @click="reset"
      >
        恢复默认
      </DtButton>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton
        v-if="canWrite"
        icon="save"
        :loading="busy"
        :disabled="loading || !dirty || hasPendingDanger"
        data-test="runtime-params-save"
        @click="askSave"
      >
        保存
      </DtButton>
    </template>
  </DtModal>
</template>
