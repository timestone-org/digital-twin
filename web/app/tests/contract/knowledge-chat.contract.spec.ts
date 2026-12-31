/** @fileoverview 校验知识库对话前后端约定的反问工具名称与自报客户端工具清单。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASSISTANT_ASK_TOOL } from '@dt/contracts'

import { BUILTIN_CLIENT_TOOLS } from '@/features/ai/builtinTools'
import { KNOWLEDGE_CLIENT_TOOLS } from '@/features/knowledgeChat/turnRunner'

// 后端知识库对话工具目录路径
const TOOLS_DIR = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'ai-server',
  'src',
  'knowledge_server',
  'apps',
  'chat',
  'services',
  'tools',
)
const CLIENT_PY = join(TOOLS_DIR, 'client.py') // 后端客户端总注册表文件路径
const COLLECT_PY = join(TOOLS_DIR, 'collect.py') // 后端采集工具规格文件路径
const VISUAL_PY = join(TOOLS_DIR, 'visual.py') // 后端可视化工具规格文件路径

/** 校验知识库对话的客户端工具契约。 */
describe('知识库对话的客户端工具', () => {
  /** 验证后端登记的反问工具名与前端常量一致。 */
  it('后端登记的反问工具名与前端实现的逐字相同', () => {
    const line = readFileSync(CLIENT_PY, 'utf8')
      .split('\n')
      .find((one) => one.startsWith('ASK_TOOL = '))

    expect(line).toBe(`ASK_TOOL = "${ASSISTANT_ASK_TOOL}"`)
  })

  /** 验证页面内建反问工具清单仅包含反问工具。 */
  it('这一页自报的内建反问工具只有反问那一个', () => {
    expect([...BUILTIN_CLIENT_TOOLS]).toEqual([ASSISTANT_ASK_TOOL])
  })

  /** 验证前后端声明的全部客户端工具名称逐字一致。 */
  it('知识库对话全部 6 个客户端工具名在前后端逐字对齐', () => {
    const backendSource = [CLIENT_PY, COLLECT_PY, VISUAL_PY]
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n')
    for (const name of KNOWLEDGE_CLIENT_TOOLS) {
      expect(backendSource).toContain(`"${name}"`)
    }
    expect([...KNOWLEDGE_CLIENT_TOOLS]).toEqual([
      ASSISTANT_ASK_TOOL,
      'collect.search_points',
      'collect.watch_point',
      'collect.query_history',
      'diagram.render',
      'chart.render',
    ])
  })
})
