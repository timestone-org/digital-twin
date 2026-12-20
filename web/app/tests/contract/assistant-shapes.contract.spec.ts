/** @fileoverview 校验助手共享类型、枚举、事件名及提问工具参数与后端契约一致。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  AssistantAskAnswer,
  AssistantAskOption,
  AssistantAskRequest,
  AssistantCapability,
  AssistantContextUsage,
  AssistantModelProfile,
  AssistantMcpWritePrepare,
  AssistantMcpWriteDecision,
  AssistantMcpWriteResult,
  AssistantMessage,
  AssistantParsedAttachment,
  AssistantSession,
  AssistantSessionDetail,
  AssistantSkill,
  AssistantStep,
  AssistantReceiptsAck,
  AssistantReceipts,
  AssistantToolResult,
} from '@dt/contracts'
import {
  ASSISTANT_ASK_TOOL,
  ASSISTANT_DELTA_CHANNELS,
  ASSISTANT_EVENT_NAMES,
  ASSISTANT_MESSAGE_ROLES,
  ASSISTANT_STEP_KINDS,
  ASSISTANT_STEP_STATES,
  ASSISTANT_SURFACE_KINDS,
} from '@dt/contracts'

/** 接口模型定义中的属性字段结构。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// 助手服务接口契约文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'ai-server',
  'assistant',
  'openapi.json',
)

const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
  components: { schemas: Record<string, OpenApiSchema> }
}
const schemas = spec.components.schemas

// 助手对话枚举定义文件路径
const ENUMS_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'ai-server',
  'src',
  'ai_assistant',
  'apps',
  'chat',
  'enums.py',
)

// 模型输出事件定义文件路径
const EVENTS_PATH = join(
  process.cwd(),
  '..',
  'server',
  'domain',
  'llmcore',
  'src',
  'llmcore',
  'output',
  'events.py',
)

// 客户端工具核心规格文件路径
const CLIENT_SPECS_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'ai-server',
  'src',
  'ai_assistant',
  'apps',
  'chat',
  'services',
  'tools',
  'providers',
  'client_specs',
  'core.py',
)

/** 将对象类型键映射为真值标记的辅助类型。 */
type Keys<T> = Record<keyof T, true>

// 待核对契约字段的助手模型映射
const SHAPES: Record<string, Record<string, true>> = {
  McpWritePrepareOut: {
    call_id: true,
    tool_name: true,
    arguments: true,
    target: true,
    impact: true,
    ticket: true,
    expires_at: true,
  } satisfies Keys<AssistantMcpWritePrepare>,
  McpWriteDecisionIn: {
    ticket: true,
    confirm: true,
  } satisfies Keys<AssistantMcpWriteDecision>,
  McpWriteResultOut: {
    call_id: true,
    output: true,
    error: true,
  } satisfies Keys<AssistantMcpWriteResult>,
  ReceiptsIn: { tool_results: true } satisfies Keys<AssistantReceipts>,
  ToolResultIn: {
    call_id: true,
    output: true,
    error: true,
  } satisfies Keys<AssistantToolResult>,
  ReceiptsOut: { accepted_call_ids: true } satisfies Keys<AssistantReceiptsAck>,
  CapabilityOut: {
    is_model_enabled: true,
    skills: true,
    models: true,
    default_model_id: true,
    default_effort: true,
    attachment_suffixes: true,
  } satisfies Keys<AssistantCapability>,
  ModelProfileOut: {
    id: true,
    label: true,
    is_ready: true,
    has_vision: true,
    models: true,
    efforts: true,
  } satisfies Keys<AssistantModelProfile>,
  SkillOut: {
    name: true,
    title: true,
    summary: true,
    surface_kinds: true,
    required_codes: true,
  } satisfies Keys<AssistantSkill>,
  SessionOut: {
    id: true,
    user_id: true,
    title: true,
    surface_kind: true,
    surface_ref: true,
    is_archived: true,
    row_version: true,
    last_error: true,
    model_profile: true,
    reasoning_effort: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<AssistantSession>,
  SessionDetailOut: {
    id: true,
    user_id: true,
    title: true,
    surface_kind: true,
    surface_ref: true,
    is_archived: true,
    row_version: true,
    last_error: true,
    model_profile: true,
    reasoning_effort: true,
    created_at: true,
    updated_at: true,
    messages: true,
    plan_json: true,
  } satisfies Keys<AssistantSessionDetail>,
  MessageOut: {
    id: true,
    session_id: true,
    seq: true,
    role: true,
    content_json: true,
    usage_json: true,
    steps: true,
    created_at: true,
  } satisfies Keys<AssistantMessage>,
  AttachmentParseOut: {
    is_truncated: true,
    text: true,
    summary: true,
  } satisfies Keys<AssistantParsedAttachment>,
  StepOut: {
    id: true,
    message_id: true,
    seq: true,
    kind: true,
    name: true,
    state: true,
    input_json: true,
    output_json: true,
    error: true,
    started_at: true,
    ended_at: true,
    created_at: true,
  } satisfies Keys<AssistantStep>,
}

/** 校验助手共享类型与后端接口模型字段一致。 */
describe('@dt/contracts 的助手类型与 openapi.json 的字段一致', () => {
  /** 验证单个助手模型与后端接口定义的字段完全一致。 */
  it.each(Object.keys(SHAPES))('%s', (schemaName) => {
    const schema = schemas[schemaName]
    expect(schema, `openapi.json 里没有 ${schemaName}`).toBeDefined()
    const actual = Object.keys(schema?.properties ?? {}).sort()
    const declared = Object.keys(SHAPES[schemaName] ?? {}).sort()
    expect(actual).toEqual(declared)
  })
})

/** 校验工作面枚举集合在前后端完全一致。 */
describe('工作面的闭合集合两侧一致', () => {
  /** 读取后端声明的工作面标识集合。 */
  function backendSurfaceKinds(): string[] {
    const source = readFileSync(ENUMS_PATH, 'utf8')
    const block = /SURFACE_KINDS = \(([\s\S]*?)\)/.exec(source)?.[1] ?? ''
    return [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '')
  }

  /** 验证已成功读取后端工作面枚举清单。 */
  it('确实读到了后端那份清单（读不到就等于这条闸没跑）', () => {
    expect(backendSurfaceKinds().length).toBeGreaterThan(0)
  })

  /** 验证前后端工作面枚举值完全一致。 */
  it('两侧逐字相同', () => {
    expect([...ASSISTANT_SURFACE_KINDS].sort()).toEqual(
      backendSurfaceKinds().sort(),
    )
  })
})

/** 校验消息角色、步骤种类与状态枚举在前后端一致。 */
describe('三个闭合集合与后端 enums.py 里的那一份逐字相同', () => {
  /**
   * 读取后端枚举模块中的指定字符串元组集合。
   * @param name 枚举常量名
   */
  function backendTuple(name: string): string[] {
    const source = readFileSync(ENUMS_PATH, 'utf8')
    const block = new RegExp(`${name} = \\(([\\s\\S]*?)\\)`).exec(source)?.[1]
    return [...(block ?? '').matchAll(/"([^"]+)"/g)].map(
      (match) => match[1] ?? '',
    )
  }

  /** 验证消息角色枚举在前后端一致。 */
  it('消息角色', () => {
    expect([...ASSISTANT_MESSAGE_ROLES].sort()).toEqual(
      backendTuple('MESSAGE_ROLES').sort(),
    )
  })

  /** 验证步骤种类枚举在前后端一致。 */
  it('步骤种类', () => {
    expect([...ASSISTANT_STEP_KINDS].sort()).toEqual(
      backendTuple('STEP_KINDS').sort(),
    )
  })

  /** 验证步骤状态枚举在前后端一致。 */
  it('步骤状态', () => {
    expect([...ASSISTANT_STEP_STATES].sort()).toEqual(
      backendTuple('STEP_STATES').sort(),
    )
  })
})

/** 校验事件流事件名、增量通道与上下文载荷字段一致。 */
describe('事件流的事件名两侧逐字相同', () => {
  /** 验证上下文用量载荷字段与后端定义一致。 */
  it('上下文事件的六个字段与后端 ContextPayload 逐字一致', () => {
    const source = readFileSync(
      join(
        process.cwd(),
        '..',
        'server',
        'domain',
        'llmcore',
        'src',
        'llmcore',
        'output',
        'payloads.py',
      ),
      'utf8',
    )
    const block =
      /class ContextPayload\(BaseModel\):([\s\S]*?)(?=\nclass )/.exec(
        source,
      )?.[1] ?? ''
    const fields = [...block.matchAll(/^ {4}(\w+):/gm)].map((match) => match[1])
    const declared = {
      used_tokens: true,
      max_tokens: true,
      percent: true,
      is_estimated: true,
      state: true,
      compression_count: true,
    } satisfies Keys<AssistantContextUsage>
    expect(fields.sort()).toEqual(Object.keys(declared).sort())
  })

  /** 读取后端声明的全部输出事件名称。 */
  function backendEventNames(): string[] {
    const source = readFileSync(EVENTS_PATH, 'utf8')
    const block = /EVENT_SPECS: [\s\S]*?\n\)/.exec(source)?.[0] ?? ''
    const constants = [...block.matchAll(/name=(EVENT_[A-Z_]+)/g)].map(
      (match) => match[1] ?? '',
    )
    return constants.map((name) => {
      const assigned = new RegExp(`^${name} = "([^"]+)"`, 'm').exec(source)
      return assigned?.[1] ?? name
    })
  }

  /** 验证已成功读取后端事件名清单。 */
  it('确实读到了后端那份清单（读不到就等于这条闸没跑）', () => {
    expect(backendEventNames().length).toBeGreaterThan(0)
  })

  /** 验证前后端事件名称集合完全一致。 */
  it('两侧逐字相同', () => {
    expect([...ASSISTANT_EVENT_NAMES].sort()).toEqual(
      backendEventNames().sort(),
    )
  })

  /** 验证增量通道枚举与后端定义一致。 */
  it('增量的两路与后端的字面量一致', () => {
    const source = readFileSync(
      join(
        process.cwd(),
        '..',
        'server',
        'domain',
        'llmcore',
        'src',
        'llmcore',
        'deltas.py',
      ),
      'utf8',
    )
    const block = /DeltaChannel = Literal\[([^\]]*)\]/.exec(source)?.[1] ?? ''
    const channels = [...block.matchAll(/"([^"]+)"/g)].map(
      (match) => match[1] ?? '',
    )
    expect([...ASSISTANT_DELTA_CHANNELS].sort()).toEqual(channels.sort())
  })
})

/** 校验提问工具入参及回执字段与后端规格一致。 */
describe('user.ask 的入参两侧逐字一致', () => {
  const VOCABULARY = new Set([
    'type',
    'description',
    'properties',
    'required',
    'items',
    'additionalProperties',
  ])

  /** 读取后端规格中的提问工具定义片段。 */
  function askBlock(): string {
    const source = readFileSync(CLIENT_SPECS_PATH, 'utf8')
    const from = source.indexOf(`name="${ASSISTANT_ASK_TOOL}"`)
    const to = source.indexOf('runs_on="client"', from)
    return from < 0 || to < 0 ? '' : source.slice(from, to)
  }

  /** 提取提问工具定义中的参数与选项字段名。 */
  function backendKeys(): string[] {
    return [...askBlock().matchAll(/"(\w+)":/g)]
      .map((match) => match[1] ?? '')
      .filter((name) => !VOCABULARY.has(name))
      .sort()
  }

  /** 验证已成功读取后端提问工具规格片段及字段。 */
  it('确实读到了后端那一段（读不到就等于这条闸没跑）', () => {
    expect(askBlock().length).toBeGreaterThan(0)
    expect(backendKeys().length).toBeGreaterThan(0)
  })

  /** 验证提问工具参数与选项字段与前端类型完全一致。 */
  it('参数名一个不多一个不少', () => {
    const declared: Record<string, true> = {
      question: true,
      options: true,
      allow_multiple: true,
      allow_free_text: true,
      free_text_label: true,
    } satisfies Keys<AssistantAskRequest>
    const perOption: Record<string, true> = {
      value: true,
      label: true,
      hint: true,
    } satisfies Keys<Required<AssistantAskOption>>
    expect(backendKeys()).toEqual(
      [...Object.keys(declared), ...Object.keys(perOption)].sort(),
    )
  })

  /** 验证提问工具规格将问题与选项标记为必填。 */
  it('问题与选项两格是必给的', () => {
    const required = /\[\s*"question",\s*"options",?\s*\]/
    expect(required.test(askBlock())).toBe(true)
  })

  /** 验证提问工具规格包含回执所需的全部字段名。 */
  it('回执那三格在规格里说清了', () => {
    const answer: Record<string, true> = {
      picked: true,
      free_text: true,
      is_cancelled: true,
    } satisfies Keys<AssistantAskAnswer>
    const block = askBlock()
    for (const key of Object.keys(answer)) expect(block).toContain(key)
  })
})
