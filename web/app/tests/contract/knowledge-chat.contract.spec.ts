/** @fileoverview 校验知识库对话前后端约定的反问工具名称与自报客户端工具清单。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASSISTANT_ASK_TOOL } from '@dt/contracts'

import { BUILTIN_CLIENT_TOOLS } from '@/features/ai/builtinTools'

// 后端客户端工具定义文件路径
const CLIENT_PY = join(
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
  'client.py',
)

/** 校验知识库对话的客户端工具契约。 */
describe('知识库对话的客户端工具', () => {
  /** 验证后端登记的反问工具名与前端常量一致。 */
  it('后端登记的反问工具名与前端实现的逐字相同', () => {
    const line = readFileSync(CLIENT_PY, 'utf8')
      .split('\n')
      .find((one) => one.startsWith('ASK_TOOL = '))

    expect(line).toBe(`ASK_TOOL = "${ASSISTANT_ASK_TOOL}"`)
  })

  /** 验证页面自报的客户端工具仅包含反问工具。 */
  it('这一页自报的客户端工具只有反问那一个', () => {
    expect([...BUILTIN_CLIENT_TOOLS]).toEqual([ASSISTANT_ASK_TOOL])
  })
})
