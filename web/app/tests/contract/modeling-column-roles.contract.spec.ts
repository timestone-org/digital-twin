/** @fileoverview 校验数据帧列角色中文译名表与后端列角色枚举集合逐项对齐。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 前端工作区根目录路径
const WEB_ROOT = process.cwd()

// 后端数据帧列角色定义文件路径
const FRAME_PY = join(
  WEB_ROOT,
  '..',
  'server',
  'services',
  'platform-server',
  'src',
  'platform_server',
  'apps',
  'modeling',
  'operators',
  'frame.py',
)

// 前端数据帧展示组件路径
const FRAME_VUE = join(
  WEB_ROOT,
  'app',
  'src',
  'pages',
  'Modeling',
  'Canvas',
  'components',
  'FrameView.vue',
)

const PY_CONST = /^(ROLE_[A-Z_]+)\s*=\s*"([a-z_]+)"$/gm // 匹配后端列角色常量定义
const PY_TUPLE = /^COLUMN_ROLES[^=]*=\s*\(([^)]*)\)/m // 匹配后端列角色汇总元组
// 匹配前端列角色中文译名表
const TS_TABLE = /const ROLE_LABELS: Record<string, string> = \{([^}]*)\}/
const TS_KEY = /^\s*([a-z_]+):/gm // 匹配前端译名表键名

/** 从后端源码提取全部列角色取值并排序。 */
function backendRoles(): string[] {
  const source = readFileSync(FRAME_PY, 'utf8')
  const values = new Map(
    [...source.matchAll(PY_CONST)].map(([, name, value]) => [
      name,
      value ?? '',
    ]),
  )
  const listed = PY_TUPLE.exec(source)?.[1] ?? ''
  return listed
    .split(',')
    .map((name) => values.get(name.trim()) ?? '')
    .filter((role) => role !== '')
    .sort()
}

/** 从前端组件提取全部列角色译名键并排序。 */
function frontendRoles(): string[] {
  const block = TS_TABLE.exec(readFileSync(FRAME_VUE, 'utf8'))?.[1] ?? ''
  return [...block.matchAll(TS_KEY)].map(([, key]) => key ?? '').sort()
}

/** 校验前后端列角色集合一致。 */
describe('列角色两侧对齐', () => {
  /** 验证前后端列角色解析结果均非空。 */
  it('两侧都扫得出东西来，别让下面那条对着空表报绿', () => {
    expect(backendRoles().length).toBeGreaterThanOrEqual(3)
    expect(frontendRoles().length).toBeGreaterThanOrEqual(3)
  })

  /** 验证前端译名表键集与后端列角色集合完全一致。 */
  it('译名表的键集与后端的取值集合一个不多一个不少', () => {
    expect(frontendRoles()).toEqual(backendRoles())
  })
})
