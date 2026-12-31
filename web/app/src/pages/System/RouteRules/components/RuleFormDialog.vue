<script setup lang="ts">
/**
 * @fileoverview 路由规则新增与修改弹窗，支持配置匹配条件、优先级、启用状态及所需权限码。
 */
import { computed, ref, watch } from 'vue'
import type { HttpMethod, MatchMode, RouteRule } from '@dt/contracts'
import { HTTP_METHODS } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtSpinner,
} from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'

import * as admin from '@/api/admin'
import { describeError } from '@/composables/useAsyncList'
import PermissionCodePicker from '@/features/permissions/PermissionCodePicker.vue'
import { usePermissionCatalog } from '@/features/permissions/usePermissionCatalog'

const catalog = usePermissionCatalog()

const props = defineProps<{ modelValue: boolean; rule: RouteRule | null }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [message: string]
}>()

/** 路由规则表单编辑状态。 */
interface RuleForm {
  path_pattern: string
  http_method: HttpMethod
  match_mode: MatchMode
  /** 规则优先级输入值。 */
  priority: string
  is_enabled: boolean
  description: string
}

// 新建路由规则的表单默认值
const BLANK_FORM: RuleForm = {
  path_pattern: '/api/v1/',
  http_method: 'GET',
  match_mode: 'all',
  priority: '500',
  is_enabled: true,
  description: '',
}

/**
 * 将路由规则转换为表单状态；为空时返回默认表单。
 * @param rule 待编辑的路由规则
 */
function toForm(rule: RouteRule | null): RuleForm {
  if (rule === null) return { ...BLANK_FORM }
  return {
    ...BLANK_FORM,
    path_pattern: rule.path_pattern,
    http_method: rule.http_method,
    match_mode: rule.match_mode,
    priority: String(rule.priority),
    is_enabled: rule.is_enabled,
    description: rule.description ?? '',
  }
}

const form = ref<RuleForm>({ ...BLANK_FORM })
const selected = ref<Set<string>>(new Set())
const busy = ref(false)
const error = ref<string | null>(null)

const { isDirty } = useFormDirty([form, selected], () => props.modelValue)

const isEdit = computed(() => props.rule !== null)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    error.value = null
    form.value = toForm(props.rule)
    selected.value = new Set(props.rule?.permission_codes ?? [])
    void catalog.ensure()
  },
  { immediate: true },
)

const PRIORITY_PATTERN = /^\d+$/ // 非负整数优先级格式校验

/** 校验输入并提交路由规则保存请求。 */
async function onSubmit(): Promise<void> {
  if (busy.value || !catalog.ready.value) return
  if (!PRIORITY_PATTERN.test(String(form.value.priority).trim())) {
    error.value = '优先级必须为非负整数'
    return
  }
  busy.value = true
  error.value = null
  const payload = {
    path_pattern: form.value.path_pattern,
    http_method: form.value.http_method,
    match_mode: form.value.match_mode,
    priority: Number(String(form.value.priority).trim()),
    is_enabled: form.value.is_enabled,
    permission_codes: [...selected.value],
  }
  try {
    if (props.rule) {
      await admin.updateRouteRule(props.rule.id, {
        ...payload,
        description: form.value.description,
      })
      emit('saved', '规则已更新')
    } else {
      await admin.createRouteRule({
        ...payload,
        description: form.value.description || undefined,
      })
      emit('saved', '规则已创建')
    }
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
    :model-value="modelValue"
    :dirty="isDirty"
    :close-on-backdrop="!busy"
    :title="isEdit ? '修改规则' : '新增规则'"
    width="48rem"
    description="修改将影响系统访问权限，最长约需 10 秒在各服务副本生效。"
    @update:model-value="
      (open) => {
        if (!busy) emit('update:modelValue', open)
      }
    "
  >
    <div class="dt-form-grid">
      <DtInput
        v-model="form.path_pattern"
        class="dt-form-grid__wide"
        label="路径模式"
        required
        hint="路径以 / 开头，* 可跨路径层级匹配，例如 /api/v1/auth/users*。"
      />
      <div class="dt-form-grid dt-form-grid__wide">
        <DtSelect
          v-model="form.http_method"
          label="方法"
          :options="HTTP_METHODS.map((m) => ({ value: m, label: m }))"
        />
        <DtInput
          v-model="form.priority"
          label="优先级"
          type="text"
          hint="取值范围为 0 至 999，数值越大越优先。仅使用首条匹配规则。"
        />
      </div>
      <DtSelect
        v-model="form.match_mode"
        label="判定模式"
        :options="[
          { value: 'all', label: '全部满足（all）' },
          { value: 'any', label: '满足任一（any）' },
        ]"
      />
      <DtInput v-model="form.description" label="说明" />
      <DtCheckbox v-model="form.is_enabled" label="启用规则" />

      <div class="dt-form-grid__wide">
        <p class="m-0 mb-2 text-xs font-semibold text-text-secondary">
          需要的权限码
          <span class="font-normal text-text-disabled">
            （未选择权限码时，所有已登录用户均可通过此规则，匿名用户仍无法访问。）
          </span>
        </p>
        <DtNotice v-if="catalog.error.value" intent="danger">
          {{ catalog.error.value }}
        </DtNotice>
        <DtSpinner v-else-if="!catalog.ready.value" label="读取权限目录" />
        <PermissionCodePicker
          v-else
          v-model="selected"
          :groups="catalog.groups.value"
        />
      </div>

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
      <DtButton
        :loading="busy"
        :disabled="!catalog.ready.value"
        @click="onSubmit"
      >
        保存
      </DtButton>
    </template>
  </DtModal>
</template>
