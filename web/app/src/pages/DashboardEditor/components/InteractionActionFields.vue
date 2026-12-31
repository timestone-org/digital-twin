<script setup lang="ts">
/**
 * @fileoverview 联动动作参数编辑表单，根据动作类型展示目标节点、互斥组、弹窗或大屏跳转配置项。
 */
import { computed } from 'vue'
import type {
  DtSelectOption,
  InteractionAction,
  InteractionNavigateByValueAction,
} from '@dt/contracts'
import { DtButton, DtInput, DtNotice, DtSelect, DtIconButton } from '@dt/ui'

import DashboardRefControl from '@/features/dashboard/controls/DashboardRefControl.vue'
import { useRowKeys } from '@/features/dashboard/rowKeys'
import InteractionTargetPicker from './InteractionTargetPicker.vue'
import InteractionValueRoutes from './InteractionValueRoutes.vue'
import { NAVIGATE_TARGET_FIELD } from '../scripts/interactionOptions'

/** 互斥切换动作中的单组值与目标节点配置。 */
type ActiveGroup = { value: string; targets: string[] }
/** 按值跳转动作中的单条路由配置项。 */
type ValueRoute = InteractionNavigateByValueAction['routes'][number]

const props = defineProps<{
  action: InteractionAction
  targetOptions: readonly DtSelectOption[]
}>()

const emit = defineEmits<{ update: [action: InteractionAction] }>()

const targets = computed<readonly string[]>(() =>
  'targets' in props.action ? props.action.targets : [],
)

const groups = computed<readonly ActiveGroup[]>(() =>
  props.action.type === 'setActive' ? props.action.groups : [],
)

const routes = computed<readonly ValueRoute[]>(() =>
  props.action.type === 'navigateByValue' ? props.action.routes : [],
)

const modalTarget = computed(() =>
  props.action.type === 'openModal' ? props.action.target : '',
)

const modalTitle = computed(() =>
  props.action.type === 'openModal' ? (props.action.title ?? '') : '',
)

const navigateTarget = computed(() =>
  props.action.type === 'navigate' ? props.action.target : '',
)

const groupKeys = useRowKeys(() => groups.value.length)

const groupRows = computed(() =>
  groups.value.map((group, index) => ({
    key: groupKeys.keys.value[index] ?? `group-${index}`,
    group,
  })),
)

/**
 * 更新显隐或切换动作的目标节点列表。
 * @param next 新的目标节点标识列表
 */
function setTargets(next: string[]): void {
  const type = props.action.type
  if (type !== 'show' && type !== 'hide' && type !== 'toggle') return
  emit('update', { type, targets: next })
}

/**
 * 向上提交更新后的互斥切换分组列表。
 * @param next 新的分组列表
 */
function writeGroups(next: ActiveGroup[]): void {
  emit('update', { type: 'setActive', groups: next })
}

/** 新增一组空的互斥切换规则。 */
function addGroup(): void {
  writeGroups([...groups.value, { value: '', targets: [] }])
}

/**
 * 按行键删除指定的互斥切换分组。
 * @param key 分组行唯一键
 */
function removeGroup(key: string): void {
  const index = groupKeys.indexOf(key)
  if (index < 0) return
  groupKeys.removeAt(index)
  writeGroups(groups.value.filter((_group, at) => at !== index))
}

/**
 * 局部更新指定互斥切换分组的字段。
 * @param key 分组行唯一键
 * @param patch 需要合并的分组字段
 */
function patchGroup(key: string, patch: Partial<ActiveGroup>): void {
  const index = groupKeys.indexOf(key)
  if (index < 0) return
  writeGroups(
    groups.value.map((group, at) =>
      at === index ? { ...group, ...patch } : group,
    ),
  )
}

/**
 * 更新指定互斥切换分组的匹配触发值。
 * @param key 分组行唯一键
 * @param value 新的触发值
 */
function onGroupValue(key: string, value: string): void {
  patchGroup(key, { value })
}

/**
 * 更新指定互斥切换分组的目标节点列表。
 * @param key 分组行唯一键
 * @param next 新的目标节点标识列表
 */
function onGroupTargets(key: string, next: string[]): void {
  patchGroup(key, { targets: next })
}

/**
 * 向上提交更新后的按值跳转路由列表。
 * @param next 新的跳转路由列表
 */
function writeRoutes(next: ValueRoute[]): void {
  emit('update', { type: 'navigateByValue', routes: next })
}

/**
 * 更新打开弹窗动作的内容节点。
 * @param target 目标内容节点标识
 */
function onModalTarget(target: string): void {
  if (props.action.type !== 'openModal') return
  emit('update', { ...props.action, target })
}

/**
 * 更新打开弹窗动作的标题文案，留空时移除标题。
 * @param raw 输入的标题文本
 */
function onModalTitle(raw: string): void {
  if (props.action.type !== 'openModal') return
  const title = raw.trim()
  emit('update', {
    type: 'openModal',
    target: props.action.target,
    ...(title === '' ? {} : { title }),
  })
}

/**
 * 更新大屏跳转动作的目标大屏标识。
 * @param raw 选中的目标大屏值
 */
function onNavigateTarget(raw: unknown): void {
  emit('update', {
    type: 'navigate',
    target: typeof raw === 'string' ? raw : '',
  })
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <InteractionTargetPicker
      v-if="
        action.type === 'show' ||
        action.type === 'hide' ||
        action.type === 'toggle'
      "
      label="目标节点"
      :targets="targets"
      :options="targetOptions"
      @update:targets="setTargets"
    />
    <template v-else-if="action.type === 'setActive'">
      <div
        v-for="row in groupRows"
        :key="row.key"
        class="flex flex-col gap-1"
        data-test="ix-group"
      >
        <DtInput
          size="sm"
          label="选中值"
          :model-value="row.group.value"
          placeholder="触发事件携带的值"
          help="事件值与设定值一致时，显示本组所选节点。"
          data-test="ix-group-value"
          @update:model-value="onGroupValue(row.key, $event)"
        >
          <template #actions>
            <DtButton
              size="sm"
              variant="ghost"
              intent="danger"
              icon="trash"
              aria-label="删除这一组"
              data-test="ix-group-remove"
              @click="removeGroup(row.key)"
            />
          </template>
        </DtInput>
        <InteractionTargetPicker
          label="选中时显示"
          :targets="row.group.targets"
          :options="targetOptions"
          @update:targets="onGroupTargets(row.key, $event)"
        />
      </div>
      <DtIconButton
        size="sm"
        variant="outline"
        data-test="ix-group-add"
        intent="primary"
        icon="plus"
        label="添加一组"
        @click="addGroup"
      />
    </template>
    <div v-else-if="action.type === 'openModal'" class="dt-config-grid">
      <DtSelect
        size="sm"
        label="弹窗内容节点"
        :model-value="modalTarget"
        :options="targetOptions"
        aria-label="弹窗内容节点"
        @update:model-value="onModalTarget"
      />
      <DtInput
        size="sm"
        label="弹窗标题"
        :model-value="modalTitle"
        placeholder="留空则不显示标题栏"
        data-test="ix-modal-title"
        @update:model-value="onModalTitle"
      />
    </div>
    <template v-else-if="action.type === 'navigate'">
      <fieldset class="m-0 min-w-0 border-0 p-0">
        <legend class="mb-1.5 text-xs text-text-secondary">目标大屏</legend>
        <DashboardRefControl
          :field="NAVIGATE_TARGET_FIELD"
          :value="navigateTarget"
          data-test="ix-navigate-target"
          @update="onNavigateTarget"
        />
      </fieldset>
      <DtNotice
        v-if="navigateTarget === ''"
        intent="warning"
        icon="alert-triangle"
      >
        未选择目标大屏，触发此规则时无法跳转。
      </DtNotice>
    </template>
    <InteractionValueRoutes
      v-else-if="action.type === 'navigateByValue'"
      :routes="routes"
      @update="writeRoutes"
    />
    <p v-else class="m-0 text-2xs text-text-disabled">
      关闭当前弹窗，不需要额外字段。
    </p>
  </div>
</template>
