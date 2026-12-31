<script setup lang="ts">
/** @fileoverview API 密钥管理页面，支持签发、分页查看、筛选已吊销记录与吊销操作。 */
import { onMounted, ref } from 'vue'
import type { ApiKey, DtDataColumn } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtDataView,
  DtIconButton,
  DtSwitch,
  useConfirm,
  useToast,
} from '@dt/ui'

import * as admin from '@/api/admin'
import * as apiKeys from '@/api/apiKeys'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell } from '@/components/layout'
import { describeError, useAsyncList } from '@/composables/useAsyncList'
import { useDirectoryLabels } from '@/composables/useDirectoryLabels'
import { useViewMode } from '@/composables/useViewMode'
import { formatDateTime } from '@/utils/datetime'
import IssueKeyDialog from './components/IssueKeyDialog.vue'
import KeyStateTag from './components/KeyStateTag.vue'
import SecretRevealDialog from './components/SecretRevealDialog.vue'

// 列表列配置
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '用途', card: 'title' },
  { key: 'owner', label: '归属账号', width: '12rem' },
  { key: 'state', label: '状态', width: '7rem' },
  { key: 'lastUsed', label: '最近使用', width: '12rem' },
  { key: 'expires', label: '过期', width: '12rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '7rem',
    card: 'actions',
  },
]

const toast = useToast()
const confirm = useConfirm()

const view = useViewMode('system-api-keys')
const showRevoked = ref(false)
const issueOpen = ref(false)
const issued = ref<{ name: string; secret: string } | null>(null)
const mutating = ref(false)

const list = useAsyncList<ApiKey>((query) =>
  apiKeys.listApiKeys({
    should_include_revoked: showRevoked.value ? true : undefined,
    ...query,
  }),
)

const userNames = useDirectoryLabels(
  () => list.items.value.map((row) => row.user_id),
  async (id, signal) => (await admin.getUser(id, signal)).username,
)

/**
 * 切换是否显示已吊销密钥并刷新列表。
 * @param next 是否包含已吊销记录
 */
async function toggleRevoked(next: boolean): Promise<void> {
  showRevoked.value = next
  await list.reloadFromFirstPage()
}

/**
 * 展示新签发密钥并刷新列表。
 * @param result 签发结果
 */
async function onIssued(result: {
  name: string
  secret: string
}): Promise<void> {
  issued.value = result
  await list.reload()
}

/**
 * 确认并吊销指定 API 密钥。
 * @param row 目标密钥记录
 */
async function revoke(row: ApiKey): Promise<void> {
  if (mutating.value) return
  const ok = await confirm.ask({
    title: '吊销密钥',
    message:
      `吊销后，密钥「${row.name}」（${row.prefix}…）将立即失效。` +
      '继续使用该密钥的第三方请求将返回 HTTP 401。此操作不可撤销。',
    confirmText: '吊销',
    danger: true,
  })
  if (!ok) return
  mutating.value = true
  try {
    await apiKeys.revokeApiKey(row.id)
    toast.success('密钥已吊销')
    await list.reload()
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    mutating.value = false
  }
}

onMounted(() => void list.reload())
</script>

<template>
  <AppShell title="API 密钥" subtitle="第三方系统与嵌入页面的常驻凭据">
    <template #actions>
      <PermGuard :codes="[PERMISSION_CODES.userManage]" explain>
        <DtButton size="sm" icon="plus" @click="issueOpen = true">
          签发密钥
        </DtButton>
      </PermGuard>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtDataView
        v-model:view="view"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :rows="list.items.value"
        :loading="list.loading.value"
        :error="list.error.value"
        :pagination="list.pager.value"
        :layout="{
          fixedLayout: true,
          minWidth: '63.5rem',
          cardColumns: 3,
          cardMinWidth: '19rem',
        }"
        :empty="{
          hint: '暂未签发密钥。可为第三方系统或嵌入页面签发账号 API 密钥。',
        }"
        @update:page="list.goToPage"
        @update:size="list.setSize"
        @retry="list.reload()"
      >
        <template #toolbar>
          <DtSwitch
            :model-value="showRevoked"
            label="显示已吊销"
            size="sm"
            @update:model-value="toggleRevoked"
          />
        </template>

        <template #summary>共 {{ list.total.value }} 条密钥</template>

        <template #cell-name="{ row }">
          <p class="m-0 truncate text-text-primary" :title="row.name">
            {{ row.name }}
          </p>
          <p class="m-0 font-mono text-2xs text-text-disabled">
            dtk_{{ row.prefix }}_••••
          </p>
        </template>

        <template #cell-owner="{ row }">
          <span
            class="block truncate"
            :title="userNames.get(row.user_id) ?? row.user_id"
            >{{ userNames.get(row.user_id) ?? row.user_id }}</span
          >
        </template>

        <template #cell-state="{ row }">
          <KeyStateTag :api-key="row" />
        </template>

        <template #cell-lastUsed="{ row }">
          {{ formatDateTime(row.last_used_at, '从未使用') }}
        </template>

        <template #cell-expires="{ row }">
          {{ formatDateTime(row.expires_at, '永不过期') }}
        </template>

        <template #cell-actions="{ row }">
          <PermGuard :codes="[PERMISSION_CODES.userManage]">
            <DtIconButton
              v-if="row.revoked_at === null"
              intent="danger"
              icon="ban"
              label="吊销"
              @click="revoke(row)"
            />
          </PermGuard>
        </template>
      </DtDataView>
    </div>

    <IssueKeyDialog v-model="issueOpen" @issued="onIssued" />
    <SecretRevealDialog :issued="issued" @close="issued = null" />
  </AppShell>
</template>
