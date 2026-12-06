<script setup lang="ts">
/**
 * @fileoverview 把一个模型版本绑到一条台账公式上。
 *
 * ⚠ 形参按**位置**对应入口契约（签名的 `inputs`，特征工程之前的列），不按名字，
 * 也不是 `feature_keys`：带独热或时间特征的链上两者个数就不同
 * （docs/MODELING_PLATFORM_DESIGN.md D4）。只有早于签名 2.0 的版本才退回特征列。
 */
import type { ModelingVersion } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
} from '@dt/ui'
import { computed } from 'vue'
import {
  useFormulaBindingChoice,
  type BindingReplacement,
} from '../scripts/useFormulaBindingChoice'

const props = defineProps<{
  version: ModelingVersion | null
  isBusy: boolean
}>()

const emit = defineEmits<{
  submit: [fxCode: string, replace?: BindingReplacement]
  close: []
}>()

const choice = useFormulaBindingChoice(() => props.version?.id ?? null)
const { id, selected, manual, manualCode, current, confirmed } = choice
const options = computed(() =>
  choice.formulas.value.map((item) => ({
    value: item.id,
    label: `${item.name}（${item.code}）`,
  })),
)
const fxCode = computed(() =>
  manual.value ? manualCode.value.trim() : (selected.value?.code ?? ''),
)

/** 按位置排好的形参：入口契约优先，旧版本没有契约时退回特征列。 */
const slots = computed(() => {
  const inputs = props.version?.signature.inputs ?? []
  if (inputs.length > 0)
    return inputs.map((item) => ({
      key: item.key,
      text:
        item.label && item.label !== item.key
          ? `${item.label}（${item.key}）`
          : item.key,
    }))
  return (props.version?.feature_keys ?? []).map((key) => ({ key, text: key }))
})

const signature = computed(() => {
  const args = slots.value
    .map((_, at) => selected.value?.params[at]?.name ?? `参数${at + 1}`)
    .join(', ')
  return `PREDICT('${fxCode.value || '公式编码'}'${args ? `, ${args}` : ''})`
})

const incompatibility = computed(() => {
  const formula = selected.value
  if (!formula) return ''
  const params = formula.params
  if (params.some((param) => param.kind !== 'column'))
    return '此公式含取值形参，模型入口需要列形参。'
  if (params.length !== slots.value.length)
    return `公式有 ${params.length} 个形参，模型需要 ${slots.value.length} 个入口列。`
  if (
    current.value?.param_map.some((item, at) => item.param !== params[at]?.name)
  )
    return '公式的形参已变化，与旧绑定的快照不一致。请先在绑定列表核对并解除旧绑定。'
  return ''
})
const needsConfirmation = computed(
  () =>
    current.value?.param_map.some(
      (item, at) => item.feature !== slots.value[at]?.key,
    ) ?? false,
)
const canSubmit = computed(
  () =>
    props.version?.is_servable &&
    !props.isBusy &&
    fxCode.value !== '' &&
    !choice.loading.value &&
    !choice.error.value &&
    !incompatibility.value &&
    (!needsConfirmation.value || confirmed.value),
)

function submit(): void {
  if (!canSubmit.value) return
  const saved = current.value
  if (saved)
    emit('submit', fxCode.value, {
      id: saved.id,
      isRemapConfirmed: needsConfirmation.value,
    })
  else emit('submit', fxCode.value)
}
</script>

<template>
  <DtModal
    :model-value="props.version !== null"
    title="绑到台账公式"
    :description="
      props.version ? `${props.version.name} v${props.version.version}` : ''
    "
    width="30rem"
    @update:model-value="emit('close')"
  >
    <div class="flex flex-col gap-3">
      <DtNotice
        v-if="props.version && !props.version.is_servable"
        intent="danger"
      >
        这个版本不可用于取数：{{ props.version.unservable_reason }}
      </DtNotice>
      <DtInput
        v-if="manual"
        v-model="manualCode"
        label="公式编码"
        hint="填公式库里已有的自定义公式编码；还没有的话先在版本详情里「注册为公式」"
        required
      />
      <DtSelect
        v-else
        v-model="id"
        label="已有公式"
        aria-label="选择已有公式"
        :options="options"
        :disabled="choice.isCatalogLoading.value || props.isBusy"
        :display="{
          searchable: true,
          placeholder: '选择已有公式',
          searchPlaceholder: '搜索公式名称或编码',
          emptyText: '没有匹配的已启用自定义公式',
        }"
      />
      <DtNotice v-if="choice.catalogError.value" intent="warning">
        {{ choice.catalogError.value }}
        <DtButton size="sm" variant="outline" @click="choice.load"
          >重试读取公式</DtButton
        >
      </DtNotice>
      <section v-if="props.version" class="dt-ml-bind__params">
        <h4>形参按位置对应入口列</h4>
        <ol>
          <li v-for="(slot, at) in slots" :key="slot.key">
            {{ selected?.params[at]?.name || `第 ${at + 1} 个参数` }} →
            {{ slot.text }}
            {{
              current?.param_map[at]
                ? `（原入口：${current.param_map[at]?.feature}）`
                : ''
            }}
          </li>
        </ol>
        <p class="dt-ml-bind__signature">{{ signature }}</p>
      </section>
      <p
        v-if="choice.loading.value"
        role="status"
        class="text-caption text-text-secondary"
      >
        正在核对已有绑定…
      </p>
      <DtNotice v-if="choice.error.value" intent="warning">
        {{ choice.error.value }}
        <DtButton size="sm" variant="outline" @click="choice.check"
          >重新核对绑定</DtButton
        >
      </DtNotice>
      <DtNotice v-if="incompatibility" intent="warning">{{
        incompatibility
      }}</DtNotice>
      <template v-if="current">
        <p class="text-caption text-text-secondary">
          已绑定 {{ current.model_name ?? '既有模型'
          }}{{
            current.model_version === null ||
            current.model_version === undefined
              ? ''
              : ` v${current.model_version}`
          }}。
        </p>
        <DtCheckbox
          v-if="needsConfirmation && !incompatibility"
          v-model="confirmed"
          label="确认新的形参与入口列对应关系"
          aria-label="确认新的形参与入口列对应关系"
        />
      </template>
    </div>
    <template #footer>
      <DtButton variant="ghost" intent="neutral" @click="emit('close')"
        >取消</DtButton
      >
      <DtButton :disabled="!canSubmit" :loading="props.isBusy" @click="submit">
        {{ current ? '确认换版' : '绑定' }}
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-ml-bind {
  &__params {
    h4 {
      margin: 0 0 0.25rem;
      color: var(--text-secondary);
      font-size: var(--ctl-hint-fs-sm);
    }

    ol {
      margin: 0;
      padding-left: 1.25rem;
      color: var(--text-primary);
      font-size: var(--ctl-fs-sm);
    }
  }

  &__signature {
    margin: 0.5rem 0 0;
    padding: 0.375rem 0.5rem;
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
    color: var(--text-title);
    font-family: var(--font-mono);
    font-size: var(--ctl-hint-fs-md);
  }
}
</style>
