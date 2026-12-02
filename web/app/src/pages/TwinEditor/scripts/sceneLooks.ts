/** @fileoverview 模型检查器的场景风格，复用场景已有的背景与特效参数。 */
import type {
  TwinLightColumn,
  TwinModelRef,
  TwinPedestal,
  TwinStarfield,
} from '@dt/twin-config'

export interface SceneLook {
  id: string
  label: string
  hint: string
  background: string
  starfield: Partial<TwinStarfield>
  pedestal: Partial<TwinPedestal>
  lightColumn: Partial<TwinLightColumn>
}

const stage: Partial<TwinPedestal> = {
  enabled: true,
  ring: true,
  grid: true,
  gradientGround: true,
  contactShadow: true,
  reflection: 'none',
  radius: 1.35,
}

export const SCENE_LOOKS: readonly SceneLook[] = [
  {
    id: 'studio',
    label: '科技展台',
    hint: '深蓝背景、青色刻度底座和静态星点',
    background: '#071322',
    starfield: { enabled: true, density: 0.45, speed: 0, nebula: false },
    pedestal: { ...stage, color: '#52d6e8' },
    lightColumn: { enabled: false },
  },
  {
    id: 'aurora',
    label: '极光扫描',
    hint: '靛蓝星云、紫色底座和循环扫描光罩',
    background: '#100e24',
    starfield: { enabled: true, density: 0.7, speed: 0.15, nebula: true },
    pedestal: { ...stage, color: '#aa9cff' },
    lightColumn: {
      enabled: true,
      color: '#a4b6ff',
      mode: 'dome',
      intensity: 0.6,
      speed: 0.65,
      height: 1.15,
      rise: 'loop',
    },
  },
  {
    id: 'overlay',
    label: '透明叠加',
    hint: '透出底层大屏，关闭舞台特效',
    background: '',
    starfield: { enabled: false },
    pedestal: { enabled: false },
    lightColumn: { enabled: false },
  },
]

/** 将同一风格的所有视觉参数写成一次检查器修改。 */
export function applySceneLook(
  model: TwinModelRef,
  look: SceneLook,
): TwinModelRef {
  const { starfield, pedestal, lightColumn } = model.sceneEffects
  return {
    ...model,
    background: look.background,
    sceneEffects: {
      starfield: { ...starfield, ...look.starfield },
      pedestal: { ...pedestal, ...look.pedestal },
      lightColumn: { ...lightColumn, ...look.lightColumn },
    },
  }
}

/** 仅比较当前风格指定的参数。 */
function matches<T extends object>(actual: T, patch: Partial<T>): boolean {
  return (Object.keys(patch) as (keyof T)[]).every(
    (key) => actual[key] === patch[key],
  )
}

/** 已保存或手调的场景都从当前参数确定选中态。 */
export function matchesSceneLook(
  model: TwinModelRef,
  look: SceneLook,
): boolean {
  const { starfield, pedestal, lightColumn } = model.sceneEffects
  return (
    model.background === look.background &&
    matches(starfield, look.starfield) &&
    matches(pedestal, look.pedestal) &&
    matches(lightColumn, look.lightColumn)
  )
}
