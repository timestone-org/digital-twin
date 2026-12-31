<script setup lang="ts">
/** @fileoverview 路由规则匹配预演入口按钮与弹窗，按全量启用规则模拟路径与方法的访问判定。 */
import { computed, onBeforeUnmount, ref } from 'vue'
import type { DtSelectOption, RouteRule } from '@dt/contracts'
import { HTTP_METHODS } from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice, DtSelect, DtTag } from '@dt/ui'

import * as admin from '@/api/admin'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from '@/stores/auth'
import { decide } from '../scripts/matcher'

const PAGE_SIZE = 200 // 单次分页拉取上限

const auth = useAuthStore()

const open = ref(false)
const rules = ref<readonly RouteRule[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)
const raced = useRacedFetch()

/** 获取全部已启用的路由规则。 */
async function fetchAllEnabled(): Promise<RouteRule[]> {
  const collected: RouteRule[] = []
  for (let page = 1; ; page += 1) {
    const batch = await admin.listRouteRules({
      is_enabled: true,
      page,
      size: PAGE_SIZE,
    })
    collected.push(...batch.items)
    if (batch.items.length === 0 || collected.length >= batch.total) {
      return collected
    }
  }
}

/** 打开匹配测试弹窗并加载最新启用规则。 */
function openDialog(): void {
  open.value = true
  loading.value = true
  loadError.value = null
  void raced.run(fetchAllEnabled, {
    ok: (all) => {
      rules.value = all
    },
    fail: (caught) => {
      loadError.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}

onBeforeUnmount(raced.cancel)

const method = ref('GET')
const path = ref('/api/v1/auth/users')

// 可选 HTTP 方法列表
const METHOD_OPTIONS: readonly DtSelectOption[] = HTTP_METHODS.map((name) => ({
  value: name,
  label: name,
}))

// 匹配结果展示文案与语义映射
const OUTCOME_TEXT = {
  granted: { label: '放行', intent: 'success' },
  insufficient: { label: '权限不足 → 403', intent: 'danger' },
  no_rule: { label: '无规则命中 → 拒绝', intent: 'warning' },
} as const

const result = computed(() =>
  decide(rules.value, path.value, method.value, auth.permissions),
)
const outcome = computed(() => OUTCOME_TEXT[result.value.outcome])
</script>

<template>
  <DtButton
    variant="outline"
    intent="neutral"
    size="sm"
    icon="route"
    @click="openDialog"
  >
    路由匹配测试
  </DtButton>

  <DtModal
    v-model="open"
    title="路由匹配测试"
    width="32rem"
    description="根据请求方法和路径模拟匹配过程，检查规则优先级和当前账号的访问权限。"
  >
    <div class="flex flex-col gap-4">
      <div class="flex flex-wrap items-start gap-3">
        <DtSelect
          v-model="method"
          class="w-32"
          label="方法"
          :options="METHOD_OPTIONS"
          :display="{ searchable: false }"
        />
        <DtInput
          v-model="path"
          class="min-w-[16rem] flex-1"
          label="路径"
          hint="匹配时忽略查询参数和末尾斜杠，与服务端规则一致。"
        />
      </div>

      <DtNotice v-if="loadError" intent="danger" icon="alert-circle">
        规则加载失败：{{ loadError }}
      </DtNotice>
      <div v-else-if="loading" class="text-xs text-text-secondary">
        正在加载全部启用规则…
      </div>
      <div v-else class="flex flex-wrap items-center gap-2 text-xs">
        <DtTag :intent="outcome.intent" size="md">{{ outcome.label }}</DtTag>
        <template v-if="result.rule">
          <span class="text-text-secondary">命中</span>
          <code class="text-accent-secondary">
            {{ result.rule.http_method }} {{ result.rule.path_pattern }}
          </code>
          <span class="text-text-disabled">
            priority {{ result.rule.priority }}
          </span>
        </template>
        <span v-else class="text-text-disabled">
          受管路径未匹配到启用的规则，请求将被拒绝。
        </span>
      </div>

      <DtNotice intent="warning" icon="alert-triangle">
        本次测试使用当前账号的 {{ auth.permissions.size }} 个权限码，
        实际访问权限以服务端判定为准。
      </DtNotice>
    </div>

    <template #footer>
      <DtButton variant="ghost" intent="neutral" @click="open = false">
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>
