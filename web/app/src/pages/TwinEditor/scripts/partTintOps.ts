/** @fileoverview 部件染色规则与色阶档位的初始模板创建。 */
import {
  DEFAULT_TINT_GRADIENT,
  type TwinPartTint,
  type TwinTintStop,
} from '@dt/twin-config'

// 新染色规则的预置初始档位
const SEED_STOPS: readonly TwinTintStop[] = [
  {
    id: 'stop-1',
    match: 'equals',
    from: null,
    to: null,
    equals: '0',
    color: '--state-danger',
    label: '停机',
  },
  {
    id: 'stop-2',
    match: 'equals',
    from: null,
    to: null,
    equals: '1',
    color: '--state-success',
    label: '运行',
  },
]

/** 创建带预置档位的新染色规则。 */
export function newTintRule(): TwinPartTint {
  return {
    mode: 'stops',
    stops: SEED_STOPS.map((stop) => ({ ...stop })),
    gradient: { ...DEFAULT_TINT_GRADIENT },
    fallback: '',
  }
}

/**
 * 创建一个在现有规则内标识不重复的新染色档位。
 * @param stops 当前规则已有的档位列表
 */
export function blankTintStop(stops: readonly TwinTintStop[]): TwinTintStop {
  const taken = new Set(stops.map((stop) => stop.id))
  let serial = stops.length + 1
  while (taken.has(`stop-${serial}`)) serial += 1
  return {
    id: `stop-${serial}`,
    match: 'range',
    from: null,
    to: null,
    equals: '',
    color: '',
    label: '',
  }
}
