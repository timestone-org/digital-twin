/** @fileoverview 校验前后端及技能声明之间的客户端工具名称一致性。 */
import { readFileSync } from 'node:fs'
import integrations from '../../../../server/services/ai-server/src/ai_assistant/apps/chat/skills/integrations.json'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASSISTANT_ASK_TOOL } from '@dt/contracts'

import { BUILTIN_CLIENT_TOOLS } from '@/features/ai/builtinTools'
import { EDITOR_TOOLS } from '@/pages/DashboardEditor/scripts/aiSurface'
import { TABLE_TOOLS } from '@/pages/Dataset/TableDetail/scripts/aiSurface'
import { REPORT_TOOLS } from '@/pages/Reports/Editor/scripts/aiSurface'
import { TWIN_TOOLS } from '@/pages/TwinEditor/scripts/aiSurface'
import { TWIN_2D_TOOLS } from '@/pages/Twin2dEditor/scripts/aiSurface'

// 助手对话模块服务端源码目录
const CHAT_DIR = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'ai-server',
  'src',
  'ai_assistant',
  'apps',
  'chat',
)

// 客户端工具规格模块文件名列表
const SPEC_FILES = [
  'core.py',
  'report.py',
  'twin.py',
  'twin2d.py',
  'interaction.py',
  'look.py',
]

const SPEC_DIR = ['services', 'tools', 'providers', 'client_specs'] // 客户端工具规格目录相对路径片段

// 各工作面声明实现的客户端工具映射
const SURFACE_TOOLS: Record<string, readonly string[]> = {
  'dashboard-editor': EDITOR_TOOLS,
  'twin-editor': TWIN_TOOLS,
  'twin2d-editor': TWIN_2D_TOOLS,
  'dataset-table': TABLE_TOOLS,
  'report-editor': REPORT_TOOLS,
}

/** 读取后端登记的全部客户端工具名称。 */
function backendClientTools(): string[] {
  const found: string[] = []
  for (const file of SPEC_FILES) {
    const source = readFileSync(join(CHAT_DIR, ...SPEC_DIR, file), 'utf8')
    for (const block of source.split('ToolSpec(').slice(1)) {
      const name = /name="([^"]+)"/.exec(block)?.[1]
      if (name !== undefined && block.includes('runs_on="client"')) {
        found.push(name)
      }
    }
  }
  return found
}

/** 技能及其关联工作面和客户端工具声明。 */
interface SkillDecl {
  name: string
  surfaces: string[]
  clientTools: string[]
}

/** 提取全部技能的工作面与客户端工具声明。 */
function skillDecls(): SkillDecl[] {
  return integrations.map((entry) => ({
    name: entry.name,
    surfaces: entry.surface_kinds,
    clientTools: entry.client_tools,
  }))
}

/** 校验客户端工具名称在前后端与技能配置间一致。 */
describe('客户端工具两侧同名', () => {
  /** 验证已成功读取后端工具规格与技能声明。 */
  it('确实读到了后端那几份规格（读不到就等于这条闸没跑）', () => {
    expect(backendClientTools().length).toBeGreaterThan(10)
    expect(skillDecls().length).toBeGreaterThan(3)
  })

  /** 验证每个页面声明的客户端工具均存在对应后端规格。 */
  it('页面自报的每一个工具，后端都有一份规格', () => {
    const declared = new Set(backendClientTools())
    const ghosts = Object.entries(SURFACE_TOOLS).flatMap(([kind, tools]) =>
      tools
        .filter((tool) => !declared.has(tool))
        .map((tool) => `${kind}:${tool}`),
    )
    expect(ghosts).toEqual([])
  })

  /** 验证每份后端工具规格均由工作面或内建工具实现。 */
  it('后端每一份规格，至少有一个页面实现了它', () => {
    const builtin = new Set(BUILTIN_CLIENT_TOOLS)
    const implemented = new Set(Object.values(SURFACE_TOOLS).flat())
    const orphans = backendClientTools().filter(
      (tool) => !implemented.has(tool) && !builtin.has(tool),
    )
    expect(orphans).toEqual([])
  })

  /** 验证内建交互工具在后端有规格且不属于具体工作面。 */
  it('内建的那一批确实在规格里，且不归任何工作面', () => {
    const declared = new Set(backendClientTools())
    expect(declared.has(ASSISTANT_ASK_TOOL)).toBe(true)
    const implemented = new Set(Object.values(SURFACE_TOOLS).flat())
    expect(implemented.has(ASSISTANT_ASK_TOOL)).toBe(false)
  })

  /** 验证技能声明的工具在其关联的每个工作面均已实现。 */
  it('技能声明的工具，它每个工作面都实现了', () => {
    const missing = skillDecls().flatMap((skill) =>
      skill.surfaces.flatMap((kind) => {
        const tools = new Set(SURFACE_TOOLS[kind] ?? [])
        return skill.clientTools
          .filter((tool) => !tools.has(tool))
          .map((tool) => `${skill.name}@${kind}:${tool}`)
      }),
    )
    expect(missing).toEqual([])
  })
})
