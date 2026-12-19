<script setup lang="ts">
/**
 * @fileoverview 新增 / 修改路由规则。
 *
 * ⚠ 两处必须在界面上讲清楚，否则运维会照着错误的心智模型配：
 * ① 空权限码 = 「任意已登录用户」，不是匿名放行（匿名靠边缘的免认证 location）；
 * ② priority 越大越先判，且**首条命中即终局**——排低了等于没写，排高了会盖住别的规则。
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

interface RuleForm {
  path_pattern: string
  http_method: HttpMethod
  match_mode: MatchMode
  /** 表单里是字符串，提交时才转数字——输入框中间态不该被强转成 NaN。 */
  priority: string
  is_enabled: boolean
  description: string
}

const BLANK_FORM: RuleForm = {
  path_pattern: '/api/v1/',
  http_method: 'GET',
  match_mode: 'all',
  priority: '500',
  is_enabled: true,
  description: '',
}

/** 打开时把目标规则铺进表单；新建时用默认值。 */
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

// ⚠ 填了一半误点遮罩就全没了；脏着时由 DtModal 拦下误关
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
  // ⚠ immediate：组件在「已经是打开态」时被挂载（深链、或标记与挂载同一 tick）
  // 时，只监听变化的 watch 一次都不会跑，表单会是空的。
  { immediate: true },
)

/** 优先级只收非负整数串；上限由服务端校验。 */
const PRIORITY_PATTERN = /^\d+$/

async function onSubmit(): Promise<void> {
  if (busy.value || !catalog.ready.value) return
  // ⚠ 输入框是文本：不拦的话空串经 Number 变成 0（最后才判），乱写变成 NaN 发成 null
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
