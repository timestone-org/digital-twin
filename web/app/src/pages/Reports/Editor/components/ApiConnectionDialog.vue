<script setup lang="ts">
/** @fileoverview 第三方 HTTP/HTTPS 连接在线管理弹窗。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  DtButton,
  DtCheckbox,
  DtIconButton,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtTag,
  DtTextarea,
  useConfirm,
  useToast,
} from '@dt/ui'
import type { ReportApiConnectionItem, ReportSchemas } from '@dt/contracts'
import * as api from '@/api/reports'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useFormDirty } from '@/composables/useFormDirty'
import { describeError } from '@/composables/useAsyncList'
import { REPORT_CODE_PATTERN } from '../../scripts/reportDocument'

/** 第三方 HTTP 连接认证方式。 */
type AuthType = ReportSchemas['ReportApiAuthType']

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    layer?: 'modal' | 'confirm'
  }>(),
  { layer: 'confirm' },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  changed: []
}>()

// 认证方式下拉选项
const AUTH_OPTIONS: { value: AuthType; label: string }[] = [
  { value: 'none', label: '无认证' },
  { value: 'bearer', label: 'Bearer Token' },
  { value: 'api_key', label: 'API Key 请求头' },
  { value: 'basic', label: 'Basic 用户名/密码' },
  { value: 'custom_headers', label: '自定义认证请求头（JSON）' },
]

// 连接来源标签文案映射
const ORIGIN_LABEL: Record<string, string> = {
  database: '在线配置',
  env: '环境变量',
  bdm: '平台自动接入',
}

const items = ref<ReportApiConnectionItem[]>([])
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const editing = ref<ReportApiConnectionItem | null>(null)
const isFormVisible = ref(false)
const code = ref('')
const name = ref('')
const baseUrl = ref('')
const authType = ref<AuthType>('none')
const authHeaderName = ref('X-API-Key')
const username = ref('')
const credential = ref('')
const clearCredential = ref(false)
const headersText = ref('{}')
const description = ref('')
const isEnabled = ref(true)

const raced = useRacedFetch()
const confirm = useConfirm()
const toast = useToast()
const dirty = useFormDirty(
  [
    code,
    name,
    baseUrl,
    authType,
    authHeaderName,
    username,
    credential,
    clearCredential,
    headersText,
    description,
    isEnabled,
  ],
  () => props.modelValue && isFormVisible.value,
)

const credentialLabel = computed(() => {
  if (authType.value === 'bearer') return 'Bearer Token'
  if (authType.value === 'api_key') return 'API Key 值'
  if (authType.value === 'basic') return '密码'
  if (authType.value === 'custom_headers') return '认证请求头 JSON（加密存储）'
  return '凭据'
})

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    isFormVisible.value = false
    editing.value = null
    error.value = ''
    load()
  },
)

onBeforeUnmount(() => raced.cancel())

/** 加载已配置的 HTTP 连接列表。 */
function load(): void {
  loading.value = true
  error.value = ''
  void raced.run((signal) => api.listReportApiConnections(signal), {
    ok: (rows) => {
      items.value = rows
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}

/** 打开新建连接表单并重置输入项。 */
function openCreate(): void {
  editing.value = null
  code.value = ''
  name.value = ''
  baseUrl.value = 'https://'
  authType.value = 'none'
  authHeaderName.value = 'X-API-Key'
  username.value = ''
  credential.value = ''
  clearCredential.value = false
  headersText.value = '{}'
  description.value = ''
  isEnabled.value = true
  error.value = ''
  isFormVisible.value = true
}

/** 打开编辑连接表单并回填连接信息。 @param item 待编辑的连接记录 */
function openEdit(item: ReportApiConnectionItem): void {
  editing.value = item
  code.value = item.code
  name.value = item.name
  baseUrl.value = item.base_url ?? ''
  authType.value = item.auth_type ?? 'none'
  authHeaderName.value = item.auth_header_name ?? 'X-API-Key'
  username.value = item.username ?? ''
  credential.value = ''
  clearCredential.value = false
  headersText.value = JSON.stringify(item.headers ?? {}, null, 2)
  description.value = item.description ?? ''
  isEnabled.value = item.is_enabled ?? true
  error.value = ''
  isFormVisible.value = true
}

/** 设置当前选择的认证方式。 @param value 认证方式取值 */
function setAuthType(value: string): void {
  if (
    value === 'none' ||
    value === 'bearer' ||
    value === 'api_key' ||
    value === 'basic' ||
    value === 'custom_headers'
  ) {
    authType.value = value
  }
}

/** 解析并校验附加请求头 JSON 字符串。 */
function parseHeaders(): Record<string, string> {
  const parsed: unknown = JSON.parse(headersText.value.trim() || '{}')
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('附加请求头必须是键值均为字符串的 JSON 对象')
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v !== 'string') {
      throw new Error('附加请求头的值必须为字符串')
    }
    out[k] = v
  }
  return out
}

/** 校验连接表单必填项与附加请求头。 */
function validateFormInput(): {
  trimmedCode: string
  trimmedName: string
  trimmedUrl: string
  headers: Record<string, string>
} | null {
  let headers: Record<string, string>
  try {
    headers = parseHeaders()
  } catch (caught) {
    error.value =
      caught instanceof Error ? caught.message : describeError(caught)
    return null
  }
  const trimmedCode = code.value.trim()
  const trimmedName = name.value.trim()
  const trimmedUrl = baseUrl.value.trim()
  if (!editing.value && !REPORT_CODE_PATTERN.test(trimmedCode)) {
    error.value = '连接编码须以英文字母或下划线开头，仅含字母、数字、下划线'
    return null
  }
  if (!trimmedName) {
    error.value = '请填写连接名称'
    return null
  }
  if (!/^https?:\/\//i.test(trimmedUrl)) {
    error.value = '基础地址必须以 http:// 或 https:// 开头'
    return null
  }
  return { trimmedCode, trimmedName, trimmedUrl, headers }
}

/** 组装当前认证方式对应的请求字段。 */
function buildAuthFields() {
  return {
    auth_type: authType.value,
    auth_header_name:
      authType.value === 'api_key' ? authHeaderName.value.trim() : null,
    username: authType.value === 'basic' ? username.value.trim() : null,
  }
}

/** 提交新建或编辑 HTTP 连接请求。 */
async function submit(): Promise<void> {
  if (saving.value) return
  error.value = ''
  const valid = validateFormInput()
  if (!valid) return
  saving.value = true
  try {
    const auth = buildAuthFields()
    const common = {
      name: valid.trimmedName,
      base_url: valid.trimmedUrl,
      ...auth,
      headers: valid.headers,
      description: description.value.trim() || null,
      is_enabled: isEnabled.value,
    }
    if (!editing.value) {
      await api.createReportApiConnection({
        code: valid.trimmedCode,
        ...common,
        credential:
          authType.value === 'none' ? null : credential.value.trim() || null,
      })
      toast.success('HTTP 连接已创建')
    } else if (editing.value.id) {
      const isNoneAuth = authType.value === 'none'
      await api.updateReportApiConnection(editing.value.id, {
        expected_version: editing.value.row_version ?? 1,
        ...common,
        credential: isNoneAuth ? null : credential.value.trim() || null,
        should_clear_credential: isNoneAuth ? false : clearCredential.value,
      })
      toast.success('HTTP 连接已更新')
    }
    isFormVisible.value = false
    editing.value = null
    load()
    emit('changed')
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    saving.value = false
  }
}

/** 确认并删除指定的 HTTP 连接。 @param item 待删除的连接记录 */
async function remove(item: ReportApiConnectionItem): Promise<void> {
  if (!item.id) return
  const ok = await confirm.ask({
    title: '删除 HTTP 连接',
    message: `确认删除连接「${item.name}」（${item.code}）？已引用该连接的模板将无法取数。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await api.deleteReportApiConnection(item.id)
    toast.success('HTTP 连接已删除')
    load()
    emit('changed')
  } catch (caught) {
    error.value = describeError(caught)
  }
}
</script>

<template>
  <DtModal
    width="56rem"
    :layer="props.layer"
    :model-value="props.modelValue"
    :dirty="isFormVisible && dirty.isDirty.value"
    :prevent-close="saving"
    title="第三方 HTTP/HTTPS 连接管理"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex flex-col gap-4">
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
      <DtNotice intent="info">
        在线新增的连接凭据采用 Fernet 加密落库，后端请求时仍强制执行内网/环回防
        SSRF 校验；环境变量与平台自动连接优先且只读展示。
      </DtNotice>

      <div v-if="!isFormVisible" class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <strong class="text-sm">已配置连接（{{ items.length }}）</strong>
          <div class="flex gap-2">
            <DtButton
              size="sm"
              variant="ghost"
              icon="refresh-cw"
              :loading="loading"
              @click="load"
            >
              刷新
            </DtButton>
            <DtButton size="sm" icon="plus" @click="openCreate">
              新建 HTTP 连接
            </DtButton>
          </div>
        </div>
        <DtNotice v-if="!loading && !items.length" intent="warning">
          尚未配置任何第三方 HTTP 连接，点击“新建 HTTP 连接”即可在线添加。
        </DtNotice>
        <div
          v-for="item in items"
          :key="`${item.origin}-${item.code}`"
          class="flex flex-wrap items-center justify-between gap-2 rounded border border-border-subtle p-3"
        >
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <strong class="text-sm">{{ item.name }}</strong>
              <DtTag mono size="sm">{{ item.code }}</DtTag>
              <DtTag
                size="sm"
                :intent="item.origin === 'database' ? 'info' : 'neutral'"
              >
                {{ ORIGIN_LABEL[item.origin ?? 'database'] ?? item.origin }}
              </DtTag>
              <DtTag
                v-if="item.is_enabled === false"
                size="sm"
                intent="warning"
              >
                已停用
              </DtTag>
            </div>
            <p class="mt-1 truncate text-xs text-text-secondary">
              {{ item.base_url || '由环境变量托管（地址隐藏）' }} · 认证：{{
                item.auth_type ?? 'none'
              }}{{ item.has_credential ? '（已存凭据）' : '' }}
            </p>
          </div>
          <div v-if="item.origin === 'database' && item.id" class="flex gap-1">
            <DtIconButton
              size="sm"
              variant="ghost"
              icon="pencil"
              :label="`编辑连接 ${item.name}`"
              @click="openEdit(item)"
            />
            <DtIconButton
              size="sm"
              variant="ghost"
              intent="danger"
              icon="trash"
              :label="`删除连接 ${item.name}`"
              @click="remove(item)"
            />
          </div>
        </div>
      </div>

      <div v-else class="dt-form-grid">
        <DtInput
          v-model="name"
          label="连接名称"
          size="sm"
          placeholder="例如 工厂 MES 报表服务"
        />
        <DtInput
          v-model="code"
          label="连接编码"
          size="sm"
          :disabled="editing !== null"
          hint="英文字母或下划线开头，创建后不可修改"
        />
        <DtInput
          v-model="baseUrl"
          class="dt-form-grid__wide"
          label="基础 URL（HTTP/HTTPS）"
          size="sm"
          placeholder="https://mes.example.com/api"
        />
        <DtSelect
          :model-value="authType"
          label="认证方式"
          size="sm"
          :options="AUTH_OPTIONS"
          @update:model-value="setAuthType"
        />
        <DtInput
          v-if="authType === 'api_key'"
          v-model="authHeaderName"
          label="API Key 请求头名"
          size="sm"
          placeholder="X-API-Key"
        />
        <DtInput
          v-if="authType === 'basic'"
          v-model="username"
          label="用户名"
          size="sm"
        />
        <DtTextarea
          v-if="authType === 'custom_headers'"
          v-model="credential"
          class="dt-form-grid__wide"
          :label="credentialLabel"
          :rows="3"
          mono
          :placeholder="
            editing?.has_credential
              ? '已加密存储，留空则保留原凭据'
              : '{&quot;X-Auth-Token&quot;: &quot;...&quot;}'
          "
        />
        <DtInput
          v-else-if="authType !== 'none'"
          v-model="credential"
          type="password"
          :label="credentialLabel"
          size="sm"
          :placeholder="
            editing?.has_credential
              ? '已加密存储，留空则保留原凭据'
              : '请输入凭据'
          "
        />
        <DtCheckbox
          v-if="editing?.has_credential && authType !== 'none'"
          v-model="clearCredential"
          label="清除已存凭据"
        />
        <DtTextarea
          v-model="headersText"
          class="dt-form-grid__wide"
          label="附加非敏感请求头（JSON 对象，可选）"
          :rows="3"
          mono
        />
        <DtInput
          v-model="description"
          class="dt-form-grid__wide"
          label="备注说明（可选）"
          size="sm"
        />
        <DtCheckbox v-model="isEnabled" label="启用此连接" />
      </div>
    </div>

    <template #footer>
      <template v-if="isFormVisible">
        <DtButton
          size="sm"
          variant="ghost"
          intent="neutral"
          :disabled="saving"
          @click="isFormVisible = false"
        >
          返回列表
        </DtButton>
        <DtButton size="sm" icon="check" :loading="saving" @click="submit">
          {{ editing ? '保存连接' : '创建连接' }}
        </DtButton>
      </template>
      <DtButton
        v-else
        size="sm"
        variant="ghost"
        intent="neutral"
        :disabled="saving"
        @click="emit('update:modelValue', false)"
      >
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>
