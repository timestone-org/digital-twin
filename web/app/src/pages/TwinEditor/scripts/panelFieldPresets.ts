/** @fileoverview 信息牌常用测点字段的展示口径预设定义。 */
import {
  DEFAULT_PANEL_STATE,
  type TwinPanelFieldKind,
  type TwinPanelState,
} from '@dt/twin-config'

/** 常用测点字段的展示口径预设。 */
export interface PanelFieldPreset {
  /** 预设稳定标识。 */
  id: string
  label: string
  unit: string
  /** 显示小数位；为空时保持原始值。 */
  decimals: number | null
  kind: TwinPanelFieldKind
  min: number
  max: number
  state?: TwinPanelState
}

// 常用测点展示口径预设列表
export const PANEL_FIELD_PRESETS: readonly PanelFieldPreset[] = [
  {
    id: 'temperature',
    label: '温度',
    unit: '℃',
    decimals: 1,
    kind: 'bar',
    min: 0,
    max: 120,
  },
  {
    id: 'pressure',
    label: '压力',
    unit: 'MPa',
    decimals: 2,
    kind: 'bar',
    min: 0,
    max: 5,
  },
  {
    id: 'flow',
    label: '流量',
    unit: 'm³/h',
    decimals: 1,
    kind: 'sparkline',
    min: 0,
    max: 500,
  },
  {
    id: 'level',
    label: '液位',
    unit: 'm',
    decimals: 2,
    kind: 'gauge',
    min: 0,
    max: 10,
  },
  {
    id: 'power',
    label: '功率',
    unit: 'kW',
    decimals: 1,
    kind: 'hero',
    min: 0,
    max: 1000,
  },
  {
    id: 'current',
    label: '电流',
    unit: 'A',
    decimals: 2,
    kind: 'bar',
    min: 0,
    max: 100,
  },
  {
    id: 'voltage',
    label: '电压',
    unit: 'V',
    decimals: 1,
    kind: 'text',
    min: 0,
    max: 500,
  },
  {
    id: 'speed',
    label: '转速',
    unit: 'r/min',
    decimals: 0,
    kind: 'gauge',
    min: 0,
    max: 3000,
  },
  {
    id: 'frequency',
    label: '频率',
    unit: 'Hz',
    decimals: 2,
    kind: 'text',
    min: 0,
    max: 100,
  },
  {
    id: 'opening',
    label: '开度',
    unit: '%',
    decimals: 0,
    kind: 'gauge',
    min: 0,
    max: 100,
  },
  {
    id: 'runtime',
    label: '运行时长',
    unit: 'h',
    decimals: 1,
    kind: 'text',
    min: 0,
    max: 10000,
  },
  {
    id: 'status',
    label: '运行状态',
    unit: '',
    decimals: null,
    kind: 'status',
    min: 0,
    max: 1,
    state: { ...DEFAULT_PANEL_STATE, onLabel: '运行', offLabel: '停止' },
  },
  {
    id: 'switch',
    label: '开关状态',
    unit: '',
    decimals: null,
    kind: 'switch',
    min: 0,
    max: 1,
    state: { ...DEFAULT_PANEL_STATE },
  },
  {
    id: 'fault',
    label: '故障状态',
    unit: '',
    decimals: null,
    kind: 'status',
    min: 0,
    max: 1,
    state: {
      ...DEFAULT_PANEL_STATE,
      onLabel: '故障',
      offLabel: '正常',
      onTone: 'danger',
      offTone: 'success',
    },
  },
]
