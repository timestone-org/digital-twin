<script setup lang="ts">
/**
 * @fileoverview 一个模型版本的详情：输入契约、指标、指纹，以及一键注册为公式。
 *
 * ⚠ 输入契约摆的是**特征工程之前**的列（模型签名的 `inputs`），不是
 * `feature_keys`：带独热或时间特征的链上两者个数就不同，把后者摆出来会让用户
 * 去填一批根本不该由他提供的派生列（docs/MODELING_PLATFORM_DESIGN.md D4）。
 */
import type { ModelingVersion } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice, DtTag } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import PermGuard from '@/components/PermGuard.vue'

import { postprocessText } from '../scripts/postprocessText'
import SignatureTable from './SignatureTable.vue'

import { KEY_PATTERN } from '@/pages/Dataset/scripts/datasetKey'
import PredictFormula from './PredictFormula.vue'

const props = defineProps<{
  version: ModelingVersion | null
  isBusy: boolean
}>()

const emit = defineEmits<{
  register: [fxCode: string]
  close: []
}>()

const fxCode = ref('')

const inputs = computed(() => props.version?.signature.inputs ?? [])
const derived = computed(() => props.version?.signature.derived ?? [])
const postprocess = computed(() =>
  (props.version?.signature.postprocess ?? []).map(postprocessText),
)
const metrics = computed(() =>
  Object.entries(props.version?.metrics ?? {}).filter(
    ([, value]) => value !== null,
  ),
)
const fingerprint = computed(() =>
  Object.entries(props.version?.fingerprint ?? {}),
)

/** 注册出来的公式体长什么样。⚠ 形参顺序 = 入口契约的顺序，位置天然对齐。 */
const parameters = computed(() => {
  if (!inputs.value.length) return props.version?.feature_keys ?? []
  const chosen = inputs.value.map(({ label, key }) =>
    label && KEY_PATTERN.test(label) ? label : key,
  )
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const name of chosen) {
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  return inputs.value.map(({ key }, i) => {
    const name = chosen[i] ?? key
    return duplicates.has(name) ? key : name
  })
})

watch(
  () => props.version,
  (version) => {
    fxCode.value = version?.name ?? ''
  },
)
</script>

<template>
  <DtModal
    :model-value="props.version !== null"
    :title="
      props.version ? `${props.version.name} v${props.version.version}` : ''
    "
    :description="props.version?.algo ?? ''"
    width="52rem"
    @update:model-value="emit('close')"
  >
    <div v-if="props.version" class="dt-ml-detail flex flex-col gap-4">
      <DtNotice v-if="!props.version.is_servable" intent="danger">
        这个版本不可上线：{{ props.version.unservable_reason }}
      </DtNotice>

      <DtNotice
        v-if="props.version.has_legacy_utc_time_features"
        intent="warning"
      >
        此版本按 UTC
        计算时间特征。若需使用业务时区，请重新训练并发布新版本，再切换部署或更新台账公式绑定。
      </DtNotice>
      <section>
        <h4 class="dt-ml-detail__title">要提供哪几列</h4>
        <SignatureTable :rows="inputs" />
        <p v-if="derived.length > 0" class="dt-ml-detail__derived">
          另有 {{ derived.length }} 列由流水线自己造：
          <code v-for="item in derived" :key="item.key">{{ item.label }}</code>
          ——这些<strong>不用</strong>调用方提供。
        </p>
      </section>

      <section v-if="postprocess.length > 0">
        <h4 class="dt-ml-detail__title">预测值的后处理</h4>
        <ol class="dt-ml-detail__steps">
          <li v-for="text in postprocess" :key="text">{{ text }}</li>
        </ol>
      </section>

      <section v-if="metrics.length > 0">
        <h4 class="dt-ml-detail__title">发布时冻结的指标</h4>
        <p class="dt-ml-detail__row">
          <DtTag
            v-for="[name, value] in metrics"
            :key="name"
            intent="neutral"
            size="sm"
          >
            {{ name }} {{ value }}
          </DtTag>
        </p>
      </section>

      <section v-if="fingerprint.length > 0">
        <h4 class="dt-ml-detail__title">拿什么训的、在什么环境里训的</h4>
        <p class="dt-ml-detail__row dt-ml-detail__row--mono">
          <span v-for="[name, value] in fingerprint" :key="name">
            {{ name }}={{ value }}
          </span>
        </p>
      </section>

      <PermGuard
        v-if="props.version.task !== 'rule_calculation'"
        :codes="[
          PERMISSION_CODES.modelingPublish,
          PERMISSION_CODES.datasetManage,
        ]"
        explain
      >
        <section>
          <h4 class="dt-ml-detail__title">注册为公式</h4>
          <p class="dt-ml-detail__hint">
            一步建好公式库条目与绑定。形参名取上面那几列的显示名，顺序也照它——
            于是台账里写 <code>@标识(列, 列)</code> 时位置天然对齐。
          </p>
          <DtInput
            v-model="fxCode"
            class="mt-2"
            label="公式标识"
            hint="台账列里用 @标识(…) 引用它；已存在时不覆盖"
          >
            <template #actions>
              <DtButton
                :disabled="fxCode.trim() === '' || !props.version.is_servable"
                :loading="props.isBusy"
                @click="emit('register', fxCode.trim())"
              >
                注册
              </DtButton>
            </template>
          </DtInput>
          <PredictFormula
            :code="fxCode.trim() || '公式标识'"
            :parameters="parameters"
          />
        </section>
      </PermGuard>
      <DtNotice v-else intent="info">
        规则计算通过模型服务的 :calculate
        接口返回结构化结果。发布后到模型服务开通部署并配置调用密钥。
      </DtNotice>
    </div>
    <template #footer>
      <DtButton variant="ghost" @click="emit('close')">关闭</DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-ml-detail {
  &__title {
    margin: 0 0 0.375rem;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-fs-sm);

    &--mono {
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: var(--ctl-hint-fs-md);
    }
  }

  &__steps {
    margin: 0;
    padding-left: 1.25rem;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }

  &__derived,
  &__hint {
    margin: 0.375rem 0 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }

  code {
    font-family: var(--font-mono);
  }
}
</style>
