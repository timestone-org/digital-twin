<script setup lang="ts">
/**
 * @fileoverview OPC UA、只读 Modbus TCP 与 HTTP 数据源的配置表单。
 *
 * ⚠ 编码只在新建时定：它是数据源的身份，点位身份 `{source_id}:{code}` 与归档
 * 表的压缩段键都挂在它上面（docs/COLLECT_DESIGN.md §2）。
 * ⚠ 口令三态：不填=不动、填了=改成新的、勾「清空」=删掉。合成两态的话，
 * 每次改端点都会顺手把口令抹掉。
 * 协议由所在页面定死（每个协议一页），表单里只读展示。
 */
import { computed, ref, watch } from 'vue'
import type {
  CollectReadMode,
  CollectProtocol,
  CollectSource,
  CollectSourceCreateInput,
  CollectSourceUpdateInput,
  DtNumberRange,
} from '@dt/contracts'
import { COLLECT_MIN_INTERVAL_MS } from '@dt/contracts'
import {
  DtButton,
  DtField,
  DtInput,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'
import { protocolLabel } from '@/features/collect/protocols'
import {
  normalizeFingerprint,
  READ_MODES,
  SECURE_MODE,
  SECURE_POLICY,
  SECURITY_MODES,
  SECURITY_POLICIES,
  splitOptions,
} from '../scripts/sourceFormOptions'
import {
  toCreateInput,
  toUpdateInput,
  validateSourceForm,
  type SourceFormValues,
} from '../scripts/sourceFormPayload'
import { defaultHttpOptions } from '../scripts/httpSourceOptions'
import { MODBUS_OPTION_KEYS } from '../scripts/modbusOptions'
import { defaultS7Options } from '../scripts/s7Options'
import {
  certificateDiscoveryTarget,
  useOpcuaCertificateDiscovery,
} from '../scripts/useOpcuaCertificateDiscovery'
import HttpSourceFields from './HttpSourceFields.vue'
import S7SourceFields from './S7SourceFields.vue'
import { useClientCertificateRequirement } from '../scripts/useClientCertificate'
import ClientCertificateRequirement from './ClientCertificateRequirement.vue'
import OptionsEditor from './OptionsEditor.vue'
import SourceCredentialFields from './SourceCredentialFields.vue'

const props = defineProps<{
  modelValue: boolean
  source: CollectSource | null
  /** 所在页面的协议；新建按它建，编辑时以数据源自己的协议为准。 */
  fixedProtocol: CollectProtocol
  loading?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  create: [input: CollectSourceCreateInput]
  update: [input: CollectSourceUpdateInput]
}>()

/** 周期的取值范围。下限与后端 CHECK 约束同值，越界后端 422。 */
const INTERVAL_RANGE: DtNumberRange = {
  min: COLLECT_MIN_INTERVAL_MS,
  step: 100,
}

/** 名称示例按协议给：HTTP 接口不是 PLC。 */
const NAME_PLACEHOLDERS: Record<CollectProtocol, string> = {
  opcua: '如：1号生产线 PLC',
  modbus_tcp: '如：2号线 Modbus 网关',
  http: '如：能源平台接口',
  s7: '如：1号装配线 S7-1500',
}

const isEdit = computed(() => props.source !== null)

const protocol = ref<CollectProtocol>('opcua')
const name = ref('')
const code = ref('')
const description = ref('')
const endpoint = ref('')
const securityMode = ref('None')
const securityPolicy = ref('None')
const serverCertificateSha256 = ref('')
const confirmedCertificate = ref<{
  endpoint: string
  sha256: string
  der: string
} | null>(null)
const isSecure = computed(
  () =>
    securityMode.value === SECURE_MODE &&
    securityPolicy.value === SECURE_POLICY,
)
const discoveryTarget = computed(() => {
  if (!props.modelValue || protocol.value !== 'opcua') return null
  if (isEdit.value && !isSecure.value) return null
  return certificateDiscoveryTarget(endpoint.value)
})
const {
  preview,
  error: discoveryError,
  isLoading: isDiscovering,
  reload,
} = useOpcuaCertificateDiscovery(discoveryTarget)
const readMode = ref<CollectReadMode>('subscribe')
const pollIntervalMs = ref<number | undefined>(1000)
const username = ref('')
/** 空串 = 这次不改口令。 */
const credential = ref('')
/** 勾上表示把已存的口令删掉。 */
const isCredentialCleared = ref(false)
const isEnabled = ref(true)
const showClient = computed(
  () =>
    props.modelValue &&
    protocol.value === 'opcua' &&
    (isSecure.value || preview.value !== null),
)
const client = useClientCertificateRequirement(showClient)
const needsIdentity = computed(() => isEnabled.value && !client.ready)
const saving = computed(() => props.loading === true || client.writing)
/** 通用编辑器接管的连接参数。 */
const extraOptions = ref<Record<string, string>>({})

const error = ref<string | null>(null)

// ⚠ 这一屏十几个字段，误点一下遮罩就全没了；脏着时由 DtModal 拦下误关
const { isDirty } = useFormDirty(
  [
    protocol,
    name,
    code,
    description,
    endpoint,
    securityMode,
    securityPolicy,
    serverCertificateSha256,
    confirmedCertificate,
    readMode,
    pollIntervalMs,
    username,
    credential,
    isCredentialCleared,
    isEnabled,
    extraOptions,
  ],
  () => props.modelValue,
)

watch(
  endpoint,
  (next, previous) => {
    if (next.trim() === previous.trim()) return
    serverCertificateSha256.value = ''
    confirmedCertificate.value = null
  },
  { flush: 'sync' },
)

const duplicatedOptionKeys = ref<string[]>([])

function reset(target: CollectSource | null): void {
  error.value = null
  duplicatedOptionKeys.value = []
  credential.value = ''
  isCredentialCleared.value = false
  confirmedCertificate.value = null
  if (target === null) {
    protocol.value = props.fixedProtocol
    name.value = ''
    code.value = ''
    description.value = ''
    endpoint.value = ''
    securityMode.value = 'None'
    securityPolicy.value = 'None'
    serverCertificateSha256.value = ''
    readMode.value = protocol.value === 'opcua' ? 'subscribe' : 'poll'
    pollIntervalMs.value = 1000
    username.value = ''
    isEnabled.value = protocol.value !== 'modbus_tcp' && protocol.value !== 's7'
    extraOptions.value =
      protocol.value === 'http'
        ? defaultHttpOptions()
        : protocol.value === 's7'
          ? defaultS7Options()
          : {}
    return
  }
  const split = splitOptions(target.options_json)
  protocol.value = target.protocol
  name.value = target.name
  code.value = target.code
  description.value = target.description ?? ''
  endpoint.value = target.endpoint
  securityMode.value = split.mode
  securityPolicy.value = split.policy
  serverCertificateSha256.value = split.fingerprint
  if (split.certificateDer !== undefined)
    confirmedCertificate.value = {
      endpoint: target.endpoint.trim(),
      sha256: normalizeFingerprint(split.fingerprint),
      der: split.certificateDer,
    }
  readMode.value = target.read_mode
  pollIntervalMs.value = target.poll_interval_ms
  username.value = target.username ?? ''
  isEnabled.value = target.is_enabled
  extraOptions.value = split.rest
}

watch(
  () => [props.modelValue, props.source, props.fixedProtocol] as const,
  ([open]) => {
    if (open) reset(props.source)
  },
  { immediate: true },
)

/** 校验下拉框返回的读取模式。 */
const readModeValue = computed<string>({
  get: () => readMode.value,
  set: (next) => {
    readMode.value = next === 'poll' ? 'poll' : 'subscribe'
  },
})

/** 表单此刻的取值，交给纯函数去校验与组装请求体。 */
function values(): SourceFormValues {
  return {
    protocol: protocol.value,
    name: name.value,
    code: code.value,
    description: description.value,
    endpoint: endpoint.value,
    securityMode: securityMode.value,
    securityPolicy: securityPolicy.value,
    serverCertificateSha256: serverCertificateSha256.value,
    certificateDer: certificateForCurrentEndpoint(),
    readMode: readMode.value,
    pollIntervalMs: pollIntervalMs.value ?? Number.NaN,
    username: username.value,
    credential: credential.value,
    isCredentialCleared: isCredentialCleared.value,
    isEnabled: isEnabled.value,
    extraOptions: extraOptions.value,
    hasCredential: props.source?.has_credential ?? false,
  }
}

function certificateForCurrentEndpoint(): string | undefined {
  const trusted = confirmedCertificate.value
  if (
    trusted?.endpoint === endpoint.value.trim() &&
    trusted.sha256 === normalizeFingerprint(serverCertificateSha256.value)
  )
    return trusted.der
  return undefined
}

function confirmAndSave(): void {
  if (needsIdentity.value || saving.value) return
  const certificate = preview.value
  if (certificate === null || certificate.endpoint !== discoveryTarget.value)
    return
  securityMode.value = SECURE_MODE
  securityPolicy.value = SECURE_POLICY
  serverCertificateSha256.value = certificate.sha256
  confirmedCertificate.value = {
    endpoint: certificate.endpoint,
    sha256: certificate.sha256,
    der: certificate.certificate_der,
  }
  submit()
}

function submit(): void {
  if (
    saving.value ||
    (protocol.value === 'opcua' && isSecure.value && needsIdentity.value)
  )
    return
  if (
    protocol.value !== 'http' &&
    protocol.value !== 's7' &&
    duplicatedOptionKeys.value.length > 0
  ) {
    error.value = `其它连接参数存在重复键名（${duplicatedOptionKeys.value.join('、')}），请修正后再保存`
    return
  }
  const current = values()
  error.value = validateSourceForm(current, isEdit.value)
  if (error.value !== null) return
  if (props.source === null) emit('create', toCreateInput(current))
  else emit('update', toUpdateInput(current))
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :title="isEdit ? '编辑数据源' : '新增数据源'"
    :description="`协议：${protocolLabel(protocol)}`"
    width="52rem"
    :dirty="isDirty"
    @update:model-value="!saving && emit('update:modelValue', $event)"
  >
    <div class="flex flex-col gap-3">
      <DtNotice v-if="error" intent="danger" icon="alert-circle">
        {{ error }}
      </DtNotice>

      <DtField label="名称" required>
        <DtInput v-model="name" :placeholder="NAME_PLACEHOLDERS[protocol]" />
      </DtField>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <DtField label="Endpoint" required>
          <DtInput
            v-model="endpoint"
            class="font-mono"
            :placeholder="
              protocol === 'opcua'
                ? 'opc.tcp://host:4840'
                : protocol === 'http'
                  ? 'https://api.example.com/metrics'
                  : protocol === 's7'
                    ? 's7://192.168.10.20:102'
                    : 'modbus.tcp://host:502'
            "
          />
        </DtField>

        <DtField
          label="编码"
          required
          :hint="
            isEdit
              ? '数据源编码用于唯一标识数据源，创建后不可修改。'
              : '数据源编码用于关联点位及其历史记录，创建后不可修改。'
          "
        >
          <DtInput
            v-model="code"
            class="font-mono"
            :disabled="isEdit"
            placeholder="如：plant1_plc"
          />
        </DtField>
      </div>

      <DtField label="描述">
        <DtInput v-model="description" placeholder="可选，用于备注用途" />
      </DtField>

      <div
        v-if="protocol === 'opcua'"
        class="grid grid-cols-1 gap-3 sm:grid-cols-2"
      >
        <DtSelect
          v-model="securityMode"
          label="安全模式"
          hint="SignAndEncrypt 搭配 Basic256Sha256。"
          :options="SECURITY_MODES"
        />
        <DtSelect
          v-model="securityPolicy"
          label="安全策略"
          :options="SECURITY_POLICIES"
        />
      </div>

      <ClientCertificateRequirement v-if="showClient" :client="client" />
      <DtInput
        v-if="protocol === 'opcua' && isSecure"
        v-model="serverCertificateSha256"
        label="服务端证书 SHA-256 指纹"
        hint="确认发现的证书，或填写采集器上已登记的指纹。用户身份使用 Anonymous（匿名）。"
        class="font-mono"
        placeholder="64 位十六进制指纹"
        required
      />
      <div v-if="discoveryTarget !== null" class="flex flex-col gap-2">
        <p
          v-if="isDiscovering"
          class="text-sm text-text-secondary"
          role="status"
        >
          采集器正在获取服务端证书…
        </p>
        <DtNotice v-else-if="discoveryError && isSecure" intent="warning">
          {{ discoveryError }}
          <DtButton variant="ghost" @click="reload">重试获取</DtButton>
        </DtNotice>
        <div
          v-else-if="preview?.endpoint === discoveryTarget"
          class="flex flex-col gap-2"
        >
          <DtNotice intent="info">
            请核对服务端证书指纹。确认后将使用 Basic256Sha256、SignAndEncrypt 和
            Anonymous 保存。
            <p class="break-all font-mono">{{ preview.sha256 }}</p>
            <p class="break-all text-sm">{{ preview.application_uri }}</p>
          </DtNotice>
          <div>
            <DtButton
              :disabled="saving || needsIdentity"
              @click="confirmAndSave"
            >
              确认证书并保存
            </DtButton>
          </div>
        </div>
      </div>
      <DtNotice
        v-if="
          protocol === 'opcua' &&
          isSecure &&
          (source?.username || source?.has_credential)
        "
        intent="info"
      >
        保存后将清除该数据源现有的账户和口令。
      </DtNotice>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <DtSelect
          v-model="readModeValue"
          label="采集模式"
          :options="READ_MODES"
          :disabled="protocol !== 'opcua'"
        />
        <DtNumberInput
          v-if="readMode === 'poll'"
          v-model="pollIntervalMs"
          :range="INTERVAL_RANGE"
          label="轮询间隔（毫秒）"
          :hint="
            protocol !== 'opcua'
              ? '仅轮询模式生效，安全下限 1000ms。'
              : '仅轮询模式生效，最小 50ms。'
          "
        />
      </div>

      <SourceCredentialFields
        v-if="protocol === 'opcua' && !isSecure"
        v-model:username="username"
        v-model:credential="credential"
        v-model:is-cleared="isCredentialCleared"
        :is-edit="isEdit"
        :has-credential="source?.has_credential ?? false"
      />

      <DtField
        v-if="protocol !== 'http' && protocol !== 's7'"
        label="其它连接参数"
        :hint="
          protocol === 'opcua'
            ? '驱动的其它可选参数。不清楚就留空。'
            : `可配置 ${MODBUS_OPTION_KEYS.join('、')}；不清楚就留空。`
        "
      >
        <OptionsEditor
          v-model="extraOptions"
          @update:duplicated="duplicatedOptionKeys = $event"
        />
      </DtField>

      <S7SourceFields v-if="protocol === 's7'" v-model="extraOptions" />

      <HttpSourceFields
        v-if="protocol === 'http'"
        v-model="extraOptions"
        v-model:username="username"
        v-model:credential="credential"
        :is-edit="isEdit"
        :has-credential="source?.has_credential ?? false"
      />

      <label
        class="flex items-center justify-between rounded-md border border-border-subtle bg-surface-sunken/40 px-3 py-2.5"
      >
        <span class="text-sm text-text-secondary">启用该数据源</span>
        <DtSwitch v-model="isEnabled" aria-label="启用该数据源" />
      </label>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="saving"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton
        :icon="isEdit ? 'save' : 'plus'"
        :loading="loading === true"
        :disabled="saving || (isSecure && needsIdentity)"
        @click="submit"
      >
        {{ isEdit ? '保存' : preview && !isSecure ? '明文创建' : '创建' }}
      </DtButton>
    </template>
  </DtModal>
</template>
