/** @fileoverview 验证 OPC UA 前端契约类型、枚举及接口封装与 opcua-server OpenAPI 规范的一致性。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { RequestOptions } from '@/api/client'
import type {
  OpcuaCertificate,
  OpcuaCredential,
  OpcuaCredentialCreated,
  OpcuaInstance,
  OpcuaInstanceAction,
  OpcuaInstanceUpdateInput,
  OpcuaNode,
  OpcuaNodePage,
  OpcuaNodeMutation,
  OpcuaNodeValue,
  OpcuaNodeWrite,
  OpcuaPortPool,
  OpcuaSession,
  OpcuaTrustedCertificate,
  Page,
} from '@dt/contracts'
import {
  OPCUA_DATA_TYPES,
  OPCUA_DESIRED_STATES,
  OPCUA_IDENTIFIER_KINDS,
  OPCUA_NODE_CLASSES,
  OPCUA_SECURITY_POLICIES,
} from '@dt/contracts'

/** OpenAPI 模型定义精简结构。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// opcua-server OpenAPI 规范文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'opcua-server',
  'openapi.json',
)

const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
  paths: Record<string, Record<string, unknown>>
  components: { schemas: Record<string, OpenApiSchema> }
}
const schemas = spec.components.schemas

/** 对象属性键集合的类型映射。 */
type Keys<T> = Record<keyof T, true>

// 待比对的 OPC UA 规范模型与前端字段集合映射
const SHAPES: Record<string, Record<string, true>> = {
  InstanceOut: {
    id: true,
    name: true,
    description: true,
    endpoint_path: true,
    endpoint_url: true,
    port: true,
    namespace_uri: true,
    security_policies: true,
    is_anonymous_allowed: true,
    is_autostart: true,
    desired_state: true,
    is_running: true,
    has_pending_restart: true,
    pending_fields: true,
    certificate: true,
    node_count: true,
    session_count: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<OpcuaInstance>,

  InstanceUpdateIn: {
    name: true,
    description: true,
    endpoint_path: true,
    namespace_uri: true,
    security_policies: true,
    is_anonymous_allowed: true,
    is_autostart: true,
  } satisfies Keys<OpcuaInstanceUpdateInput>,

  CertificateOut: {
    is_download_supported: true,
    fingerprint: true,
    subject: true,
    expires_at: true,
  } satisfies Keys<OpcuaCertificate>,

  InstanceActionOut: {
    id: true,
    endpoint_url: true,
    desired_state: true,
    is_running: true,
  } satisfies Keys<OpcuaInstanceAction>,

  PortPoolOut: {
    total: true,
    used: true,
    available: true,
    instance_count: true,
    max_instances: true,
    free_ports: true,
  } satisfies Keys<OpcuaPortPool>,

  NodeOut: {
    id: true,
    instance_id: true,
    parent_id: true,
    node_class: true,
    identifier: true,
    identifier_kind: true,
    node_id: true,
    browse_name: true,
    data_type: true,
    value_rank: true,
    array_dimensions: true,
    access_level: true,
    initial_value: true,
    description: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<OpcuaNode>,

  NodeMutationOut: {
    node: true,
    pending_fields: true,
  } satisfies Keys<OpcuaNodeMutation>,

  NodeValueOut: {
    node_id: true,
    identifier: true,
    data_type: true,
    value: true,
    is_live: true,
  } satisfies Keys<OpcuaNodeValue>,

  NodeWriteOut: {
    node_id: true,
    identifier: true,
    value: true,
  } satisfies Keys<OpcuaNodeWrite>,

  SessionOut: {
    session_id: true,
    peer: true,
    username: true,
    connected_at: true,
  } satisfies Keys<OpcuaSession>,

  CredentialOut: {
    id: true,
    instance_id: true,
    username: true,
    created_at: true,
  } satisfies Keys<OpcuaCredential>,

  CredentialCreatedOut: {
    credential: true,
    password: true,
  } satisfies Keys<OpcuaCredentialCreated>,

  TrustedCertificateOut: {
    id: true,
    instance_id: true,
    fingerprint: true,
    subject: true,
    expires_at: true,
    created_at: true,
  } satisfies Keys<OpcuaTrustedCertificate>,

  NodePageOut: {
    items: true,
    page: true,
    size: true,
    total: true,
    revision: true,
  } satisfies Keys<OpcuaNodePage>,
  Page_InstanceOut_: {
    items: true,
    page: true,
    size: true,
    total: true,
  } satisfies Keys<Page<OpcuaInstance>>,
}

/** 校验 OPC UA 契约类型的字段与 OpenAPI 规范一致。 */
describe('@dt/contracts 的 opcua 类型与 openapi.json 的字段一致', () => {
  /** 校验单个模型的字段集合与规范定义完全匹配。 */
  it.each(Object.keys(SHAPES))('%s', (schemaName) => {
    const schema = schemas[schemaName]
    expect(schema, `openapi.json 里没有 ${schemaName}`).toBeDefined()
    const actual = Object.keys(schema?.properties ?? {}).sort()
    const declared = Object.keys(SHAPES[schemaName] ?? {}).sort()
    expect(actual).toEqual(declared)
  })
})

/**
 * 读取指定模型字段在规范中的枚举取值集合。
 * @param schemaName 规范模型名称
 * @param field 目标字段名
 */
function enumOf(schemaName: string, field: string): string[] {
  const property = schemas[schemaName]?.properties?.[field]
  const found: string[] = []
  /**
   * 递归收集规范节点中声明的字符串枚举值。
   * @param node 当前遍历的规范节点
   */
  const walk = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) return
    const shape: Record<string, unknown> = { ...node }
    if (Array.isArray(shape.enum)) {
      for (const value of shape.enum) {
        if (typeof value === 'string') found.push(value)
      }
    }
    for (const value of Object.values(shape)) {
      if (Array.isArray(value)) value.forEach(walk)
      else walk(value)
    }
  }
  walk(property)
  return [...new Set(found)].sort()
}

/** 校验前端枚举常量与后端规范枚举取值一致。 */
describe('const 联合与后端枚举一致', () => {
  /** 校验节点数据类型枚举一致。 */
  it('数据类型', () => {
    expect([...OPCUA_DATA_TYPES].sort()).toEqual(
      enumOf('NodeCreateIn', 'data_type'),
    )
  })

  /** 校验节点类别枚举一致。 */
  it('节点类别', () => {
    expect([...OPCUA_NODE_CLASSES].sort()).toEqual(
      enumOf('NodeCreateIn', 'node_class'),
    )
  })

  /** 校验节点标识种类枚举一致。 */
  it('标识种类', () => {
    expect([...OPCUA_IDENTIFIER_KINDS].sort()).toEqual(
      enumOf('NodeCreateIn', 'identifier_kind'),
    )
  })

  /** 校验实例安全策略枚举一致。 */
  it('安全策略', () => {
    expect([...OPCUA_SECURITY_POLICIES].sort()).toEqual(
      enumOf('InstanceCreateIn', 'security_policies'),
    )
  })

  /** 校验实例期望状态仅包含 running 与 stopped。 */
  it('期望状态只有两档', () => {
    expect([...OPCUA_DESIRED_STATES].sort()).toEqual(['running', 'stopped'])
  })
})

/** 校验前端依赖的端口选择相关字段存在于规范中。 */
describe('入参里前端确实用得上的字段', () => {
  /** 校验创建实例入参包含端口字段。 */
  it('建实例可以点名端口——表单的端口选择器全靠它', () => {
    const properties = schemas.InstanceCreateIn?.properties ?? {}
    expect(Object.keys(properties)).toContain('port')
  })

  /** 校验端口池出参包含可用端口列表字段。 */
  it('端口池给出可选端口清单，页面才不用让人对着数字猜', () => {
    const free = schemas.PortPoolOut?.properties?.free_ports
    expect(free).toBeDefined()
  })
})

/** 校验敏感与未声明字段不会出现在对应读取模型中。 */
describe('契约里没有的东西不许在前端假装有', () => {
  /** 校验会话出参不包含令牌类型相关字段。 */
  it('会话不带令牌类型——想展示得先扩后端', () => {
    const keys = Object.keys(schemas.SessionOut?.properties ?? {})
    expect(keys).not.toContain('token_type')
    expect(keys).not.toContain('identity_token')
  })

  /** 校验凭据读面不含口令而创建回执包含口令。 */
  it('凭据的读面不含口令散列，明文只在创建回执里', () => {
    expect(Object.keys(schemas.CredentialOut?.properties ?? {})).not.toContain(
      'password',
    )
    expect(
      Object.keys(schemas.CredentialCreatedOut?.properties ?? {}),
    ).toContain('password')
  })

  /** 校验信任证书出参不含私钥字段。 */
  it('信任证书不含私钥——私钥只在挂载卷上', () => {
    const keys = Object.keys(schemas.TrustedCertificateOut?.properties ?? {})
    expect(keys.join(',')).not.toContain('private')
  })
})

/** 收集规范中除探针外的全部业务操作标识。 */
function contractOperations(): string[] {
  const found: string[] = []
  for (const [path, ops] of Object.entries(spec.paths)) {
    if (path.endsWith('/health') || path.endsWith('/ready')) continue
    const relative = path.replace('/api/v1/opcua', '')
    for (const method of Object.keys(ops)) {
      found.push(`${method.toUpperCase()} ${relative}`)
    }
  }
  return found.sort()
}

/** 校验前端接口封装完整覆盖规范中的全部业务操作。 */
describe('前端封装覆盖了契约里的每一个操作', () => {
  /** 校验调用全部封装产生的方法与路径集合与规范一致。 */
  it('调用每个封装产出的方法与路径，与 openapi 的操作集完全相同', async () => {
    const client = await import('@/api/client')
    const api = await import('@/api/opcua')
    const runtimeParams = await import('@/api/runtimeParams')
    const seen: string[] = []
    /**
     * 记录请求方法与路径并返回占位响应。
     * @param path 请求路径
     * @param options 请求配置选项
     */
    const record = <T>(path: string, options?: RequestOptions): Promise<T> => {
      seen.push(`${options?.method ?? 'GET'} ${path}`)
      if (path.startsWith('/runtime-params')) return Promise.resolve([] as T)
      return Promise.resolve({ items: [], page: 1, size: 20, total: 0 } as T)
    }
    vi.spyOn(client, 'request').mockImplementation(record)
    vi.spyOn(client, 'requestData').mockImplementation(record)
    vi.spyOn(client, 'requestBytes').mockImplementation((path, options) => {
      seen.push(`${options?.method ?? 'GET'} ${path}`)
      return Promise.resolve(new Blob())
    })

    const instance = '{instance_id}'
    const node = '{node_id}'
    await api.listInstances()
    await api.createInstance({
      name: 'a',
      namespace_uri: 'u',
      security_policies: ['NoSecurity'],
    })
    await api.getPortPool()
    await api.getInstance(instance)
    await api.downloadServerCertificate(instance, new AbortController().signal)
    await api.updateInstance(instance, {})
    await api.deleteInstance(instance)
    await api.actOnInstance(instance, 'start')
    await api.actOnInstance(instance, 'stop')
    await api.actOnInstance(instance, 'restart')
    await api.listNodes(instance)
    await api.createNode(instance, { identifier: 'i', browse_name: 'b' })
    await api.getNode(instance, node)
    await api.updateNode(instance, node, {})
    await api.deleteNode(instance, node)
    await api.readNodeValue(instance, node)
    await api.writeNodeValue(instance, node, 1)
    await api.listSessions(instance)
    await api.listCredentials(instance)
    await api.createCredential(instance, { username: 'u' })
    await api.deleteCredential(instance, '{credential_id}')
    await api.listTrustedCertificates(instance)
    await api.addTrustedCertificate(instance, 'pem')
    await api.deleteTrustedCertificate(instance, '{certificate_id}')
    await runtimeParams.listRuntimeParams('opcua')
    await runtimeParams.saveRuntimeParams('opcua', { publish_window_ms: 1700 })
    await runtimeParams.resetRuntimeParams('opcua')

    expect([...new Set(seen)].sort()).toEqual(contractOperations())
    vi.restoreAllMocks()
  })
})
