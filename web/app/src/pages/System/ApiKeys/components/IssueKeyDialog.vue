<script setup lang="ts">
/**
 * @fileoverview API 密钥签发弹窗，支持选择归属账号、填写用途与有效期并提交签发。
 */
import { computed, ref, shallowRef, watch } from 'vue'
import type { DtSelectOption, UserListItem } from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice, DtSelect, DtTag } from '@dt/ui'

import DirectorySelect from '@/components/directory/DirectorySelect.vue'
import * as admin from '@/api/admin'
import { useFormDirty } from '@/composables/useFormDirty'

import * as apiKeys from '@/api/apiKeys'
import { describeError } from '@/composables/useAsyncList'

// 有效期档位选项
const TTL_OPTIONS: readonly DtSelectOption[] = [
  { value: '90', label: '90 天' },
  { value: '365', label: '1 年' },
  { value: '730', label: '2 年' },
  { value: '0', label: '永不过期' },
]

const NEVER = '0' // 永不过期选项值

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  issued: [result: { name: string; secret: string }]
}>()

const userId = ref('')
const name = ref('')
const ttl = ref('365')
const busy = ref(false)
const error = ref<string | null>(null)

const { isDirty } = useFormDirty([userId, name, ttl], () => props.modelValue)

const picked = shallowRef<UserListItem | null>(null)
const selectedLabel = computed(() =>
  picked.value ? userLabel(picked.value) : '',
)
/**
 * 格式化归属账号显示文本。
 * @param user 账号信息
 */
function userLabel(user: UserListItem): string {
  return `${user.username}（${user.role.name}）`
}
/**
 * 将账号列表转换为下拉选项。
 * @param users 账号列表
 */
function optionsOf(users: UserListItem[]): DtSelectOption[] {
  return users.map((user) => ({ value: user.id, label: userLabel(user) }))
}
/**
 * 分页查询可选归属账号。
 * @param q 搜索关键词
 * @param page 页码
 * @param signal 请求取消信号
 */
function readUsers(q: string, page: number, signal: AbortSignal) {
  return admin.listUsers({ page, size: 200, q: q || undefined }, signal)
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    picked.value = null
    userId.value = ''
    name.value = ''
    ttl.value = '365'
    error.value = null
  },
  { immediate: true },
)

/** 校验表单并提交签发 API 密钥。 */
async function onSubmit(): Promise<void> {
  if (!userId.value || !name.value.trim()) {
    error.value = '请选择归属账号并填写用途'
    return
  }
  busy.value = true
  error.value = null
  try {
    const result = await apiKeys.issueApiKey({
      user_id: userId.value,
      name: name.value.trim(),
      expires_in_days: ttl.value === NEVER ? null : Number(ttl.value),
    })
    emit('issued', {
      name: result.api_key.name,
      secret: result.secret,
    })
    emit('update:modelValue', false)
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :dirty="isDirty"
    :close-on-backdrop="!busy"
    title="签发 API 密钥"
    description="为第三方接口或嵌入页面签发访问凭据。密钥继承归属账号的权限。"
    @update:model-value="
      (open) => {
        if (!busy) emit('update:modelValue', open)
      }
    "
  >
    <div class="flex flex-col gap-3">
      <DirectorySelect
        v-model="userId"
        label="归属账号"
        :read-page="readUsers"
        :options-of="optionsOf"
        :display="{
          selectedLabel,
          placeholder: '请选择归属账号',
          searchPlaceholder: '搜索账号名称或标识',
        }"
        @select="picked = $event"
      />

      <DtNotice v-if="picked" intent="warning" icon="shield">
        <p class="m-0">
          密钥将继承该账号所属角色「{{ picked.role.name }}」的全部权限。
        </p>
        <p v-if="picked.direct_permission_count > 0" class="m-0 mt-1">
          该账号另有
          {{ picked.direct_permission_count }}
          条直权，密钥也将继承这些单独授予的权限。
        </p>
      </DtNotice>

      <DtInput
        v-model="name"
        label="用途"
        placeholder="例如：生产系统点位写入"
        hint="请填写接入系统名称或使用场景，便于后续核对和吊销密钥。"
      />

      <DtSelect v-model="ttl" label="有效期" :options="TTL_OPTIONS" />
      <DtTag v-if="ttl === NEVER" intent="warning">
        永久密钥可用于页面嵌入。密钥不会自动过期，泄露后请立即吊销。
      </DtTag>

      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="
          () => {
            if (!busy) emit('update:modelValue', false)
          }
        "
      >
        取消
      </DtButton>
      <DtButton :loading="busy" @click="onSubmit">签发</DtButton>
    </template>
  </DtModal>
</template>
