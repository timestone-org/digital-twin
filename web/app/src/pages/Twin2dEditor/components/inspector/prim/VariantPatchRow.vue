<script setup lang="ts">
/**
 * @fileoverview 变体中单个图元的属性覆盖编辑行，展示已覆盖字段列表并支持直接编辑图元属性以生成或移除覆盖项。
 */
import { applyVariants, normalizePrimPatch } from '@dt/twin2d'
import type {
  Twin2dCondition,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dState,
  Twin2dVariant,
  Twin2dVariantCtx,
} from '@dt/twin2d'
import { DtButton } from '@dt/ui'
import { computed } from 'vue'

import PrimFields from '../PrimFields.vue'

const props = defineProps<{
  primId: string
  base: Twin2dPrim | null
  patch: Twin2dPrimPatch
}>()

const emit = defineEmits<{
  update: [patch: Twin2dPrimPatch]
  remove: []
  blur: []
}>()

const PREVIEW_WHEN: Twin2dCondition = { kind: 'state', state: 'hover' } // 预览用恒真变体条件

// 预览用变体上下文
const PREVIEW_CTX: Twin2dVariantCtx = {
  states: new Set<Twin2dState>(['hover']),
  status: null,
  tags: new Map<string, string>(),
  slots: new Map<string, unknown>(),
  fields: new Map(),
}

const DANGLING = '样式中未找到对应图元，当前属性覆盖无法生效。' // 悬空图元引用提示文案

// 图元覆盖字段中文标签映射
const KEY_LABELS: Readonly<Record<keyof Twin2dPrimPatch, string>> = {
  at: '摆位',
  size: '尺寸',
  minWidth: '最小宽',
  maxWidth: '最大宽',
  z: '层号',
  opacity: '不透明度',
  hidden: '藏起来',
  when: '渲染条件',
  anim: '循环动画',
  transition: '过渡',
  rotate: '旋转',
  scale: '等比缩放',
  transformOrigin: '变换基点',
  pointerEvents: '指针事件',
  keepUpright: '保持正立',
  layout: '排布',
  fills: '填充',
  border: '边框',
  radius: '圆角',
  shadows: '阴影',
  backdropBlur: '背板模糊',
  clip: '裁剪',
  cursor: '光标',
  coord: '坐标口径',
  shape: '几何',
  fill: '上色',
  strokes: '描边',
  gradients: '局部渐变',
  stretch: '拉伸填满',
  src: '来源',
  color: '颜色',
  font: '字体',
  lineHeight: '行高',
  align: '横向对齐',
  baseline: '基线',
  nowrap: '不换行',
  ellipsis: '省略号',
  titleAttr: '悬浮全文',
  outline: '描边字',
}

const covered = computed(() =>
  Object.entries(KEY_LABELS)
    .filter(([key]) => key in props.patch)
    .map(([key, label]) => ({ key, label })),
)

const effective = computed<Twin2dPrim | null>(() => {
  const base = props.base
  if (base === null) return null
  const variant: Twin2dVariant = {
    id: props.primId,
    when: PREVIEW_WHEN,
    patch: { [props.primId]: props.patch },
    rootPatch: {},
  }
  return applyVariants([base], [variant], PREVIEW_CTX).prims[0] ?? base
})

/**
 * 根据编辑后的图元属性计算并发出新的覆盖补丁。
 * @param next 编辑后的图元对象
 */
function onEdited(next: Twin2dPrim): void {
  const base = props.base
  if (base === null) return
  const was: Record<string, unknown> = { ...base }
  const now: Record<string, unknown> = { ...next }
  const raw: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(now)) {
    if (key in props.patch || was[key] !== value) raw[key] = value
  }
  emit('update', normalizePrimPatch(raw))
}

/**
 * 移除指定字段的覆盖配置。
 * @param key 需要移除的字段名
 */
function clearKey(key: string): void {
  const kept = Object.entries(props.patch).filter(([one]) => one !== key)
  emit('update', normalizePrimPatch(Object.fromEntries(kept)))
}
</script>

<template>
  <div
    class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
    :data-test="`vpatch-row-${primId}`"
  >
    <div class="flex items-center gap-1">
      <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
        覆盖 {{ primId }}
      </span>
      <DtButton
        size="xs"
        variant="ghost"
        intent="danger"
        icon="trash"
        aria-label="移除全部属性覆盖"
        title="移除全部属性覆盖"
        :data-test="`vpatch-remove-${primId}`"
        @click="emit('remove')"
      />
    </div>

    <p
      v-if="base === null"
      class="text-xs text-state-danger"
      :data-test="`vpatch-dangling-${primId}`"
    >
      {{ DANGLING }}
    </p>

    <div v-if="covered.length > 0" class="flex flex-wrap gap-1">
      <DtButton
        v-for="one in covered"
        :key="one.key"
        size="xs"
        variant="soft"
        intent="neutral"
        icon="close"
        :title="`移除「${one.label}」的属性覆盖`"
        :data-test="`vpatch-clear-${primId}-${one.key}`"
        @click="clearKey(one.key)"
      >
        {{ one.label }}
      </DtButton>
    </div>

    <p v-else class="text-xs text-text-disabled">
      还没盖住任何一格：下面改哪一格，哪一格就进这条覆盖。
    </p>

    <PrimFields
      v-if="effective !== null"
      :model-value="effective"
      @update:model-value="onEdited"
      @blur="emit('blur')"
    />
  </div>
</template>
