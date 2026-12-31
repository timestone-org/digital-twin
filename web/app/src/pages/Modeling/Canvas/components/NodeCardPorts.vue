<script setup lang="ts">
/** @fileoverview 具名数据输入、输出与观察菜单入口。 */
import type { ModelingOperator, ModelingPort } from '@dt/contracts'
import { DtIconButton } from '@dt/ui'
import { computed } from 'vue'
import {
  PORT_NAME_ATTR,
  PORT_NODE_ATTR,
  PORT_SIDE_ATTR,
} from '../scripts/portHits'

const props = defineProps<{
  nodeId: string
  spec: ModelingOperator | undefined
  openPorts: ReadonlySet<string> | null
  isReadonly: boolean
  isSelected: boolean
  inputLabels?: Readonly<Record<string, string>> | undefined
}>()
const emit = defineEmits<{ observe: [port: string] }>()
const inputs = computed(() => props.spec?.inputs ?? [])
const outputs = computed(() => props.spec?.outputs ?? [])
const sides = computed(
  () =>
    [
      { side: 'in', ports: inputs.value },
      { side: 'out', ports: outputs.value },
    ] as const,
)
/**
 * 获取端口在当前连线状态下的样式类名。
 * @param side 端口所在方向
 * @param name 端口名称
 */
function portMood(side: 'in' | 'out', name: string): string {
  if (props.openPorts === null) return ''
  return props.openPorts.has(`${side}:${name}`)
    ? 'dt-ml-node__port--open'
    : 'dt-ml-node__port--shut'
}
/**
 * 生成端口悬停提示文本。
 * @param port 端口定义
 * @param side 端口所在方向
 */
function hint(port: ModelingPort, side: 'in' | 'out'): string {
  return [
    port.label || port.name,
    side === 'in' ? props.inputLabels?.[port.name] : '',
    port.description,
  ]
    .filter(Boolean)
    .join(' · ')
}
</script>
<template>
  <div
    v-if="inputs.length || outputs.length"
    :class="{ 'dt-ml-node__ports--selected': isSelected }"
    class="dt-ml-node__ports"
  >
    <div
      v-for="{ side, ports } in sides"
      :key="side"
      class="dt-ml-node__side"
      :class="`dt-ml-node__side--${side}`"
    >
      <div v-for="port in ports" :key="port.name" class="dt-ml-node__port-row">
        <DtIconButton
          v-if="side === 'out' && !isReadonly"
          variant="ghost"
          size="sm"
          icon="plus"
          class="dt-ml-node__observe"
          :title="`给「${port.label || port.name}」添加可视化`"
          :label="`给「${port.label || port.name}」添加可视化`"
          @pointerdown.stop
          @dblclick.stop
          @keydown.stop
          @click.stop="emit('observe', port.name)"
        />
        <span
          class="dt-ml-node__port"
          :class="[`dt-ml-node__port--${side}`, portMood(side, port.name)]"
          :title="hint(port, side)"
          v-bind="{
            [PORT_NODE_ATTR]: nodeId,
            [PORT_NAME_ATTR]: port.name,
            [PORT_SIDE_ATTR]: side,
          }"
        >
          <i
            class="dt-ml-node__dot"
            data-port-anchor
            :data-contract="port.contract"
          />
          <span class="dt-ml-node__label">{{ port.label || port.name }}</span>
          <small
            v-if="
              side === 'in' && inputs.length > 1 && inputLabels?.[port.name]
            "
            >{{ inputLabels[port.name] }}</small
          >
        </span>
      </div>
    </div>
  </div>
</template>
<style scoped lang="scss">
.dt-ml-node {
  &__ports {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 0.3rem;
    padding: 0.3rem 0;
    border-block: 1px solid var(--border-subtle);
  }
  &__side {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  &__side--out {
    align-items: flex-end;
  }
  &__port-row {
    display: flex;
    align-items: center;
    min-width: 0;
    max-width: 100%;
    min-height: 1.45rem;
  }
  &__port {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: 1.45rem;
    min-width: 0;
    padding-inline: 0.65rem;
    cursor: crosshair;
    font-size: var(--ctl-hint-fs-sm);
  }
  &__port--out {
    align-items: flex-end;
    text-align: right;
  }
  &__dot {
    position: absolute;
    top: 50%;
    width: 0.58rem;
    height: 0.58rem;
    box-sizing: border-box;
    border: 2px solid var(--ml-node-accent);
    border-radius: 50%;
    background: var(--surface-base);
    transform: translate(-50%, -50%);
  }
  &__dot[data-contract='model'] {
    border-radius: 2px;
  }
  &__dot[data-contract='metrics'] {
    border-radius: 1px;
    transform: translate(-50%, -50%) rotate(45deg);
  }
  &__dot::after {
    position: absolute;
    inset: -0.45rem;
    content: '';
  }
  &__port--in &__dot {
    left: 0;
  }
  &__port--out &__dot {
    left: 100%;
  }
  &__port--open &__dot {
    width: 0.78rem;
    height: 0.78rem;
    background: var(--state-success);
    border-color: var(--state-success);
  }
  &__port--shut {
    opacity: 0.35;
  }
  &__observe {
    display: grid;
    place-items: center;
    flex: none;
    width: 1.35rem;
    height: 1.35rem;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    background: var(--surface-base);
    color: var(--accent-on-surface);
    cursor: pointer;
    opacity: 0;
  }
  &__ports.dt-ml-node__ports--selected &__observe,
  &__ports:hover &__observe,
  &__ports:focus-within &__observe {
    opacity: 1;
  }

  &__label,
  small {
    overflow-wrap: anywhere;
    white-space: normal;
    max-width: 100%;
    line-height: 1.35;
  }
  small {
    color: var(--text-secondary);
  }
}
</style>
