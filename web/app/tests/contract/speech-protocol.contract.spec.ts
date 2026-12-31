/** @fileoverview 验证前端语音输入协议常量与 ai-server 协议定义完全一致。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  REALTIME_AUTH_SUBPROTOCOL,
  REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE,
} from '@dt/contracts'

import * as protocol from '@/features/speech/protocol'

// ai-server 源码根目录
const SERVICE_SRC = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'ai-server',
  'src',
  'knowledge_server',
)
// 后端语音协议定义文件路径
const PROTOCOL_PY = join(
  SERVICE_SRC,
  'apps',
  'speech',
  'services',
  'protocol.py',
)
const SETTINGS_PY = join(SERVICE_SRC, 'settings.py') // 后端服务配置定义文件路径

// 前后端同名的协议常量列表
const SHARED = [
  'ACTION_STOP',
  'ACTION_CANCEL',
  'STAGE_PARTIAL',
  'STAGE_FINAL',
  'EVENT_READY',
  'EVENT_DONE',
  'SPEECH_WS_PATH',
] as const

// 前后端名称不同但值须一致的协议常量列表
const ALIASED: readonly (readonly [string, string | number])[] = [
  ['AUTH_SUBPROTOCOL', REALTIME_AUTH_SUBPROTOCOL],
  ['CLOSE_UNAUTHENTICATED', REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE],
  ['CLOSE_ASR_UNAVAILABLE', protocol.SPEECH_UNAVAILABLE_CLOSE_CODE],
]

const PREFIX_PLACEHOLDER = '{API_PREFIX}' // 路由前缀模板占位符

/**
 * 提取顶层常量赋值的右侧表达式原文。
 * @param source 源文本内容
 * @param name 目标常量名
 */
function rightHandSide(source: string, name: string): string {
  const head = `${name} = `
  const line = source.split('\n').find((one) => one.startsWith(head))
  if (line === undefined) throw new Error(`后端 protocol.py 里没有 ${name}`)
  return line.slice(head.length).trim()
}

/**
 * 解析常量字面量并展开接口前缀占位符。
 * @param raw 右侧表达式原文
 * @param apiPrefix 实际接口前缀值
 */
function literalOf(raw: string, apiPrefix: string): string {
  const isFormatted = raw.startsWith('f"') || raw.startsWith("f'")
  const isQuoted = raw.startsWith('"') || raw.startsWith("'")
  if (!isFormatted && !isQuoted) return raw
  const body = raw.slice(isFormatted ? 2 : 1, -1)
  return isFormatted ? body.replace(PREFIX_PLACEHOLDER, apiPrefix) : body
}

/** 校验语音输入协议常量在前后端保持一致。 */
describe('语音输入协议常量', () => {
  const py = readFileSync(PROTOCOL_PY, 'utf8')
  const apiPrefix = literalOf(
    rightHandSide(readFileSync(SETTINGS_PY, 'utf8'), 'API_PREFIX'),
    '',
  )

  /** 校验同名协议常量在前后端取值逐字相同。 */
  it.each(SHARED)('%s 两侧逐字相同', (name) => {
    expect(literalOf(rightHandSide(py, name), apiPrefix)).toBe(protocol[name])
  })

  /** 校验别名协议常量与前端复用常量取值逐字相同。 */
  it.each(ALIASED)('%s 与前端的同值常量逐字相同', (name, value) => {
    expect(literalOf(rightHandSide(py, name), apiPrefix)).toBe(String(value))
  })

  /** 校验语音 WebSocket 路径位于知识库接口前缀之下。 */
  it('WS 路径落在知识库前缀下，边缘那条精确匹配的 location 才接得住', () => {
    expect(protocol.SPEECH_WS_PATH.startsWith(apiPrefix)).toBe(true)
    expect(protocol.SPEECH_WS_PATH.endsWith('/speech/ws')).toBe(true)
  })
})
