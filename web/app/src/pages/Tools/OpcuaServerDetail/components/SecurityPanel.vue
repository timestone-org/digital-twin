<script setup lang="ts">
/**
 * @fileoverview 接入凭据与 X509 信任白名单——决定「哪台上位机连得进来」。
 *
 * ⚠ 新建凭据的明文口令**只在创建回执里返回一次**，接住它的是
 * `IssuedPasswordDialog`——那里说清了为什么不能用 toast。
 *
 * 两张表用 `DtDataView` 而不是手写 `<ul>`：与系统管理各页同一套空态与表格
 * 样式。这里关掉视图切换器——两张小表各摆一个切换器只是噪音。
 */
import { ref, watch } from 'vue'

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
import PermGuard from '@/components/PermGuard.vue'
import { describeError } from '@/composables/useAsyncList'
import IssuedPasswordDialog from './IssuedPasswordDialog.vue'
import ServerCertificateCard from './ServerCertificateCard.vue'

const props = defineProps<{ instance: OpcuaInstance }>()

const toast = useToast()
const confirm = useConfirm()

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
const error = ref<string | null>(null)
// 两张小表只用表格视图，切换器关掉——见文件头
const tableOnly = ref<DtDataViewMode>('table')

const credentialFormOpen = ref(false)
const certificateFormOpen = ref(false)
const newUsername = ref('')
const certificatePem = ref('')
const busy = ref(false)

/** ⚠ 只此一次的明文口令。非 null 时弹出，用户确认抄走后才清掉。 */
const issuedPassword = ref<{ username: string; password: string } | null>(null)

const loadRaced = useRacedFetch()

async function load(): Promise<void> {
  const id = props.instance.id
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
      settled: () => undefined,
    },
  )
}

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
  () => props.instance.id,
  () => {
    credentials.value = []
    certificates.value = []
    error.value = null
    issuedPassword.value = null
    void load()
  },
  { immediate: true },
)
</script>

<template>
  <div class="flex flex-col gap-4">
    <ServerCertificateCard
      :instance-id="instance.id"
      :certificate="instance.certificate"
    />

    <DtNotice v-if="error" intent="danger" icon="alert-triangle">
      {{ error }}
    </DtNotice>

    <DtCard>
      <div class="mb-3 flex items-center justify-between gap-2">
        <h3 class="m-0 text-sm font-medium">接入凭据（UserName）</h3>
        <PermGuard :codes="[PERMISSION_CODES.opcuaManage]">
          <DtIconButton
            size="sm"
            variant="outline"
            intent="primary"
            icon="plus"
            label="新建凭据"
            @click="credentialFormOpen = true"
          />
        </PermGuard>
      </div>

      <DtDataView
        v-model:view="tableOnly"
        :columns="CREDENTIAL_COLUMNS"
        :rows="credentials"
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
          <PermGuard :codes="[PERMISSION_CODES.opcuaManage]">
            <DtIconButton
              size="sm"
              variant="ghost"
              intent="danger"
              icon="trash"
              label="删除"
              :disabled="busy"
              @click="removeCredential(row)"
            />
          </PermGuard>
        </template>
      </DtDataView>
    </DtCard>

    <DtCard>
      <div class="mb-3 flex items-center justify-between gap-2">
        <h3 class="m-0 text-sm font-medium">信任证书（X509）</h3>
        <PermGuard :codes="[PERMISSION_CODES.opcuaManage]">
          <DtIconButton
            size="sm"
            variant="outline"
            intent="primary"
            icon="plus"
            label="添加证书"
            @click="certificateFormOpen = true"
          />
        </PermGuard>
      </div>

      <DtDataView
        v-model:view="tableOnly"
        :columns="CERTIFICATE_COLUMNS"
        :rows="certificates"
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
        <!-- 指纹没有空格，不许它换行就会把整张表撑出卡片；按字符折行，主体那一列才留得住 -->
        <template #cell-fingerprint="{ row }">
          <span class="font-mono text-2xs break-all text-text-disabled">
            {{ row.fingerprint }}
          </span>
        </template>
        <template #cell-actions="{ row }">
          <PermGuard :codes="[PERMISSION_CODES.opcuaManage]">
            <DtIconButton
              size="sm"
              variant="ghost"
              intent="danger"
              icon="trash"
              label="移除"
              :disabled="busy"
              @click="removeCertificate(row)"
            />
          </PermGuard>
        </template>
      </DtDataView>
    </DtCard>

    <DtModal
      :model-value="credentialFormOpen"
      title="新建接入凭据"
      :dirty="newUsername.trim() !== ''"
      :close-on-backdrop="!busy"
      @update:model-value="($event || !busy) && (credentialFormOpen = $event)"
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
          @click="credentialFormOpen = false"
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
      :close-on-backdrop="!busy"
      @update:model-value="($event || !busy) && (certificateFormOpen = $event)"
    >
      <DtField label="证书 PEM" required>
        <DtTextarea v-model="certificatePem" :rows="8" />
      </DtField>
      <template #footer>
        <DtButton
          variant="ghost"
          intent="neutral"
          :disabled="busy"
          @click="certificateFormOpen = false"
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
  </div>
</template>
