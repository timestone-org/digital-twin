<script setup lang="ts">
/** @fileoverview 新建与编辑 OPC UA 实例的配置表单弹窗。 */
import { computed, ref, watch } from 'vue'
import type {
  DtRadioOption,
  OpcuaInstance,
  OpcuaInstanceCreateInput,
  OpcuaInstanceUpdateInput,
  OpcuaSecurityPolicy,
} from '@dt/contracts'
import { OPCUA_SECURITY_POLICIES } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtField,
  DtInput,
  DtModal,
  DtNotice,
  DtRadioGroup,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { useFormDirty } from '@/composables/useFormDirty'

import {
  INSTANCE_RESTART_FIELDS,
  pendingFieldLabels,
} from '../../scripts/pendingFields'
import {
  defaultNamespaceUri,
  instanceFieldErrors,
} from '../scripts/instanceFormRules'
import { usePortPool } from '../scripts/usePortPool'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    instance: OpcuaInstance | null
    loading?: boolean | undefined
  }>(),
  { loading: false },
)
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  create: [input: OpcuaInstanceCreateInput]
  update: [input: OpcuaInstanceUpdateInput]
}>()

const restartLabels = pendingFieldLabels(INSTANCE_RESTART_FIELDS).join('、')
const isEdit = computed(() => props.instance !== null)

const name = ref('')
const description = ref('')
const endpointPath = ref('/digitaltwin')
const namespaceUri = ref('')
const policies = ref<OpcuaSecurityPolicy[]>(['Basic256Sha256_SignAndEncrypt'])
const anonymous = ref(false)
const autostart = ref(false)

// 新建实例默认选中的安全策略
const DEFAULT_POLICIES: OpcuaSecurityPolicy[] = [
  'Basic256Sha256_SignAndEncrypt',
]

// 端口分配方式单选选项
const PORT_MODES: readonly DtRadioOption[] = [
  { value: 'auto', label: '自动分配' },
  { value: 'manual', label: '指定端口' },
]

const attempted = ref(false)
const namespaceTouched = ref(false)

const portMode = ref('auto')
const port = ref('')
const pool = usePortPool()
const poolInfo = computed(() => pool.current.value)

const { isDirty, markClean } = useFormDirty(
  [
    name,
    description,
    endpointPath,
    namespaceUri,
    policies,
    anonymous,
    autostart,
    portMode,
    port,
  ],
  () => props.modelValue,
)

/** 实例表单的可编辑字段集合。 */
interface FormValues {
  name: string
  description: string
  endpointPath: string
  namespaceUri: string
  policies: OpcuaSecurityPolicy[]
  anonymous: boolean
  autostart: boolean
}

/**
 * 生成表单初始值，编辑时取自实例配置，新建时使用默认值。
 * @param target 待编辑的实例，新建时为 null
 */
function formOf(target: OpcuaInstance | null): FormValues {
  if (target === null) {
    return {
      name: '',
      description: '',
      endpointPath: '/digitaltwin',
      namespaceUri: '',
      policies: [...DEFAULT_POLICIES],
      anonymous: false,
      autostart: false,
    }
  }
  return {
    name: target.name,
    description: target.description ?? '',
    endpointPath: target.endpoint_path,
    namespaceUri: target.namespace_uri,
    policies: [...target.security_policies],
    anonymous: target.is_anonymous_allowed,
    autostart: target.is_autostart,
  }
}

/**
 * 将表单字段重置为指定实例或默认初始值。
 * @param target 待编辑的实例，新建时为 null
 */
function reset(target: OpcuaInstance | null): void {
  const form = formOf(target)
  name.value = form.name
  description.value = form.description
  endpointPath.value = form.endpointPath
  namespaceUri.value = form.namespaceUri
  policies.value = form.policies
  anonymous.value = form.anonymous
  autostart.value = form.autostart
}

watch(
  () => [props.modelValue, props.instance] as const,
  ([open, target]) => {
    if (!open) return
    reset(target)
    attempted.value = false
    namespaceTouched.value = false
    portMode.value = 'auto'
    port.value = ''
    if (target === null) {
      void pool.load(port, (defaultPort) => {
        if (!props.modelValue || props.instance !== null || port.value !== '') {
          return
        }
        const wasClean = !isDirty.value
        port.value = defaultPort
        if (wasClean) markClean()
      })
    }
  },
  { immediate: true },
)

/**
 * 切换某条安全策略的勾选状态。
 * @param policy 安全策略名称
 * @param checked 是否选中
 */
function togglePolicy(policy: OpcuaSecurityPolicy, checked: boolean): void {
  const next = new Set(policies.value)
  if (checked) next.add(policy)
  else next.delete(policy)
  policies.value = [...next]
}

watch(name, (next) => {
  if (!isEdit.value && !namespaceTouched.value)
    namespaceUri.value = defaultNamespaceUri(next)
})

/**
 * 更新命名空间 URI 并停止随名称自动预填。
 * @param value 输入的命名空间 URI
 */
function setNamespace(value: string): void {
  namespaceTouched.value = true
  namespaceUri.value = value
}

const errors = computed(() =>
  instanceFieldErrors({
    name: name.value,
    endpointPath: endpointPath.value,
    namespaceUri: namespaceUri.value,
    policies: policies.value,
  }),
)

/**
 * 判断是否展示指定字段的校验错误。
 * @param message 字段校验错误信息
 * @param value 当前字段文本值
 */
function shown(message: string | undefined, value: string): string | undefined {
  return attempted.value || value.trim() !== '' ? message : undefined
}

const isPoolExhausted = computed(
  () => !isEdit.value && poolInfo.value !== null && !pool.canPick.value,
)

const canSubmit = computed(
  () =>
    Object.keys(errors.value).length === 0 &&
    !isPoolExhausted.value &&
    (isEdit.value || portMode.value === 'auto' || port.value !== ''),
)

/** 校验并提交新建或编辑实例表单。 */
function submit(): void {
  if (props.loading) return
  attempted.value = true
  if (!canSubmit.value) return
  const target = props.instance
  const trimmedName = name.value.trim()
  const trimmedDescription = description.value.trim()
  const shared = {
    endpoint_path: endpointPath.value.trim(),
    namespace_uri: namespaceUri.value.trim(),
    security_policies: policies.value,
    is_anonymous_allowed: anonymous.value,
    is_autostart: autostart.value,
  }
  if (target !== null) {
    const update: OpcuaInstanceUpdateInput = { ...shared }
    if (trimmedName !== target.name) update.name = trimmedName
    if (trimmedDescription !== (target.description ?? ''))
      update.description = trimmedDescription
    emit('update', update)
    return
  }
  const input: OpcuaInstanceCreateInput = {
    name: trimmedName,
    description: trimmedDescription || null,
    ...shared,
  }
  if (portMode.value === 'manual') input.port = Number(port.value)
  emit('create', input)
}
</script>

<template>
  <DtModal
    width="48rem"
    :model-value="modelValue"
    :dirty="isDirty"
    :close-on-backdrop="!loading"
    :title="isEdit ? '编辑实例' : '新建实例'"
    @update:model-value="
      ($event || !loading) && emit('update:modelValue', $event)
    "
  >
    <div class="dt-form-grid">
      <DtNotice
        v-if="instance?.is_running"
        class="dt-form-grid__wide"
        intent="warning"
        icon="alert-triangle"
      >
        {{ restartLabels }}
        更新后需重启实例才会生效。重启会断开该实例的所有上位机会话。
      </DtNotice>

      <DtField
        v-slot="{ id, describedby, invalid }"
        label="名称"
        required
        :error="shown(errors.name, name)"
      >
        <DtInput
          :id="id"
          v-model="name"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          placeholder="字母开头，可含数字、下划线与短横"
        />
      </DtField>

      <template v-if="!isEdit">
        <DtNotice v-if="pool.error.value" intent="danger" icon="alert-triangle">
          端口池加载失败。{{ pool.error.value }}
        </DtNotice>
        <DtNotice
          v-else-if="isPoolExhausted"
          intent="warning"
          icon="alert-triangle"
        >
          端口池已用尽（{{ poolInfo?.used }} /
          {{ poolInfo?.total }}），无法创建新实例。
          如需扩展端口池，请同步调整部署配置和容器端口映射。
        </DtNotice>

        <DtField
          v-else-if="poolInfo"
          label="端口"
          :hint="`池内 ${poolInfo.total} 个端口，已用 ${poolInfo.used}，可选 ${poolInfo.available}；实例上限 ${poolInfo.max_instances}`"
        >
          <div class="flex flex-col gap-2">
            <DtRadioGroup
              v-model="portMode"
              :options="PORT_MODES"
              orientation="horizontal"
              aria-label="端口来源"
            />
            <DtSelect
              v-if="portMode === 'manual'"
              v-model="port"
              :options="pool.options.value"
              aria-label="端口"
            />
          </div>
        </DtField>
      </template>

      <DtField label="描述" class="dt-form-grid__wide">
        <DtInput v-model="description" placeholder="选填" />
      </DtField>

      <DtField
        label="端点路径"
        required
        :error="attempted ? errors.endpointPath : undefined"
      >
        <DtInput v-model="endpointPath" placeholder="/digitaltwin" />
      </DtField>

      <DtField
        label="命名空间 URI"
        help="标识本实例节点所属的命名空间，供客户端区分来自不同命名空间的同名节点。连接实例时使用端点地址。"
        required
        :error="attempted ? errors.namespaceUri : undefined"
      >
        <DtInput
          :model-value="namespaceUri"
          placeholder="urn:digitaltwin:plant"
          @update:model-value="setNamespace"
        />
      </DtField>

      <DtField
        label="安全策略"
        required
        class="dt-form-grid__wide"
        :error="attempted ? errors.policies : undefined"
      >
        <div class="flex flex-col gap-1">
          <DtCheckbox
            v-for="policy in OPCUA_SECURITY_POLICIES"
            :key="policy"
            :model-value="policies.includes(policy)"
            @update:model-value="togglePolicy(policy, $event)"
          >
            {{ policy }}
          </DtCheckbox>
        </div>
      </DtField>

      <DtField label="允许匿名连接">
        <DtSwitch v-model="anonymous" aria-label="允许匿名连接" />
      </DtField>

      <DtField label="随服务自启">
        <DtSwitch v-model="autostart" aria-label="随服务自启" />
      </DtField>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="props.loading"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton
        :loading="props.loading"
        :disabled="props.loading || isPoolExhausted"
        @click="submit"
      >
        {{ isEdit ? '保存' : '创建' }}
      </DtButton>
    </template>
  </DtModal>
</template>
