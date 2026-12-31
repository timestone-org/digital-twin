<script setup lang="ts">
/** @fileoverview 管理实例服务器证书、接入凭据与客户端信任证书白名单。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import type {
  DtDataColumn,
  DtDataViewMode,
  OpcuaCredential,
  OpcuaInstance,
  OpcuaTrustedCertificate,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtDataView,
  DtField,
  DtInput,
  DtModal,
  DtNotice,
  DtTextarea,
  useConfirm,
  useToast,
  DtIconButton,
} from '@dt/ui'

import * as opcua from '@/api/opcua'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import { useAuthStore } from '@/stores/auth'
import IssuedPasswordDialog from './IssuedPasswordDialog.vue'
import ServerCertificateCard from './ServerCertificateCard.vue'

const props = defineProps<{ instance: OpcuaInstance }>()

const auth = useAuthStore()
const toast = useToast()
const confirm = useConfirm()
const canManage = computed(() => auth.can([PERMISSION_CODES.opcuaManage]))

// 接入凭据表格列定义
const CREDENTIAL_COLUMNS: readonly DtDataColumn[] = [
  { key: 'username', label: '用户名', card: 'title' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '6rem',
    card: 'actions',
  },
]

// 信任证书表格列定义
const CERTIFICATE_COLUMNS: readonly DtDataColumn[] = [
  { key: 'subject', label: '主体', width: '14rem', card: 'title' },
  { key: 'fingerprint', label: '指纹' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '6rem',
    card: 'actions',
  },
]

const credentials = ref<OpcuaCredential[]>([])
const certificates = ref<OpcuaTrustedCertificate[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const tableOnly = ref<DtDataViewMode>('table')

const credentialFormOpen = ref(false)
const certificateFormOpen = ref(false)
const newUsername = ref('')
const certificatePem = ref('')
const busy = ref(false)

const issuedPassword = ref<{ username: string; password: string } | null>(null)

const loadRaced = useRacedFetch()

/**
 * 切换新建凭据弹窗开关，关闭时清空用户名输入。
 * @param open 目标开关状态
 */
function setCredentialFormOpen(open: boolean): void {
  credentialFormOpen.value = open
  if (!open) newUsername.value = ''
}

/**
 * 切换添加信任证书弹窗开关，关闭时清空证书文本输入。
 * @param open 目标开关状态
 */
function setCertificateFormOpen(open: boolean): void {
  certificateFormOpen.value = open
  if (!open) certificatePem.value = ''
}

/** 并行加载实例的接入凭据与信任证书列表。 */
async function load(): Promise<void> {
  if (!canManage.value) return
  const id = props.instance.id
  loading.value = true
  await loadRaced.run(
    async () => {
      const [creds, certs] = await Promise.all([
        opcua.listCredentials(id),
        opcua.listTrustedCertificates(id),
      ])
      return { creds, certs }
    },
    {
      ok: ({ creds, certs }) => {
        credentials.value = creds
        certificates.value = certs
        error.value = null
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        loading.value = false
      },
    },
  )
}

/**
 * 互斥执行异步变更操作并统一提示错误。
 * @param work 待执行的异步任务
 */
async function runBusy(work: () => Promise<void>): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await work()
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    busy.value = false
  }
}

/** 创建新的接入凭据并展示一次性明文口令。 */
async function addCredential(): Promise<void> {
  const username = newUsername.value.trim()
  if (username === '' || busy.value) return
  await runBusy(async () => {
    const created = await opcua.createCredential(props.instance.id, {
      username,
    })
    credentialFormOpen.value = false
    newUsername.value = ''
    issuedPassword.value = {
      username: created.credential.username,
      password: created.password,
    }
    await load()
  })
}

/**
 * 经用户确认后删除指定接入凭据。
 * @param credential 待删除的凭据
 */
async function removeCredential(credential: OpcuaCredential): Promise<void> {
  if (busy.value) return
  const ok = await confirm.ask({
    title: '删除凭据',
    message: `用「${credential.username}」连接的上位机将无法再建立新会话。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  await runBusy(async () => {
    await opcua.deleteCredential(props.instance.id, credential.id)
    toast.success('凭据已删除')
    await load()
  })
}

/** 将客户端证书加入信任白名单。 */
async function addCertificate(): Promise<void> {
  const pem = certificatePem.value.trim()
  if (pem === '' || busy.value) return
  await runBusy(async () => {
    await opcua.addTrustedCertificate(props.instance.id, pem)
    certificateFormOpen.value = false
    certificatePem.value = ''
    toast.success('证书已加入白名单')
    await load()
  })
}

/**
 * 经用户确认后将指定证书移出信任白名单。
 * @param certificate 待移除的证书
 */
async function removeCertificate(
  certificate: OpcuaTrustedCertificate,
): Promise<void> {
  if (busy.value) return
  const ok = await confirm.ask({
    title: '移出白名单',
    message: `持有该证书的上位机将无法再建立新会话（${certificate.subject}）。`,
    confirmText: '移除',
    danger: true,
  })
  if (!ok) return
  await runBusy(async () => {
    await opcua.deleteTrustedCertificate(props.instance.id, certificate.id)
    toast.success('证书已移出白名单')
    await load()
  })
}

watch(
  () => [props.instance.id, canManage.value] as const,
  ([, allowed]) => {
    loadRaced.cancel()
    credentials.value = []
    certificates.value = []
    error.value = null
    issuedPassword.value = null
    if (!allowed) {
      loading.value = false
      return
    }
    void load()
  },
  { immediate: true },
)

onBeforeUnmount(loadRaced.cancel)
</script>

<template>
  <div class="flex flex-col gap-4">
    <ServerCertificateCard
      :instance-id="instance.id"
      :certificate="instance.certificate"
    />

    <template v-if="canManage">
      <DtNotice v-if="error" intent="danger" icon="alert-triangle">
        {{ error }}
      </DtNotice>

      <DtCard>
        <div class="mb-3 flex items-center justify-between gap-2">
          <h3 class="m-0 text-sm font-medium">接入凭据（UserName）</h3>
          <DtIconButton
            size="sm"
            variant="outline"
            intent="primary"
            icon="plus"
            label="新建凭据"
            @click="setCredentialFormOpen(true)"
          />
        </div>

        <DtDataView
          v-model:view="tableOnly"
          :columns="CREDENTIAL_COLUMNS"
          :rows="credentials"
          :loading="loading && credentials.length === 0"
          :layout="{
            toggle: false,
            fill: false,
            fixedLayout: true,
            minWidth: '24rem',
          }"
          :empty="{
            title: '暂无接入凭据',
            hint: '上位机使用用户名和口令连接时需配置凭据。',
          }"
        >
          <template #cell-username="{ row }">
            <span class="font-mono text-xs">{{ row.username }}</span>
          </template>
          <template #cell-actions="{ row }">
            <DtIconButton
              size="sm"
              variant="ghost"
              intent="danger"
              icon="trash"
              label="删除"
              :disabled="busy"
              @click="removeCredential(row)"
            />
          </template>
        </DtDataView>
      </DtCard>

      <DtCard>
        <div class="mb-3 flex items-center justify-between gap-2">
          <h3 class="m-0 text-sm font-medium">信任证书（X509）</h3>
          <DtIconButton
            size="sm"
            variant="outline"
            intent="primary"
            icon="plus"
            label="添加证书"
            @click="setCertificateFormOpen(true)"
          />
        </div>

        <DtDataView
          v-model:view="tableOnly"
          :columns="CERTIFICATE_COLUMNS"
          :rows="certificates"
          :loading="loading && certificates.length === 0"
          :layout="{
            toggle: false,
            fill: false,
            fixedLayout: true,
            minWidth: '32rem',
          }"
          :empty="{
            title: '白名单为空',
            hint: '仅信任列表中的客户端证书可用于建立会话。',
          }"
        >
          <template #cell-subject="{ row }">
            <span class="block truncate" :title="row.subject">{{
              row.subject
            }}</span>
          </template>
          <template #cell-fingerprint="{ row }">
            <span class="font-mono text-2xs break-all text-text-disabled">
              {{ row.fingerprint }}
            </span>
          </template>
          <template #cell-actions="{ row }">
            <DtIconButton
              size="sm"
              variant="ghost"
              intent="danger"
              icon="trash"
              label="移除"
              :disabled="busy"
              @click="removeCertificate(row)"
            />
          </template>
        </DtDataView>
      </DtCard>

      <DtModal
        :model-value="credentialFormOpen"
        title="新建接入凭据"
        :dirty="newUsername.trim() !== ''"
        :prevent-close="busy"
        @update:model-value="setCredentialFormOpen"
      >
        <div class="flex flex-col gap-3">
          <DtNotice intent="warning" icon="alert-triangle">
            系统生成的口令仅显示一次，请在关闭窗口前妥善保存。
          </DtNotice>
          <DtField label="用户名" required>
            <DtInput v-model="newUsername" placeholder="scada-01" />
          </DtField>
        </div>
        <template #footer>
          <DtButton
            variant="ghost"
            intent="neutral"
            :disabled="busy"
            @click="setCredentialFormOpen(false)"
          >
            取消
          </DtButton>
          <DtButton
            :loading="busy"
            :disabled="busy || newUsername.trim() === ''"
            @click="addCredential"
          >
            创建
          </DtButton>
        </template>
      </DtModal>

      <DtModal
        :model-value="certificateFormOpen"
        title="添加信任证书"
        :dirty="certificatePem.trim() !== ''"
        :prevent-close="busy"
        @update:model-value="setCertificateFormOpen"
      >
        <DtField label="证书 PEM" required>
          <DtTextarea v-model="certificatePem" :rows="8" />
        </DtField>
        <template #footer>
          <DtButton
            variant="ghost"
            intent="neutral"
            :disabled="busy"
            @click="setCertificateFormOpen(false)"
          >
            取消
          </DtButton>
          <DtButton
            :loading="busy"
            :disabled="busy || certificatePem.trim() === ''"
            @click="addCertificate"
          >
            添加
          </DtButton>
        </template>
      </DtModal>

      <IssuedPasswordDialog
        :issued="issuedPassword"
        @close="issuedPassword = null"
      />
    </template>
  </div>
</template>
