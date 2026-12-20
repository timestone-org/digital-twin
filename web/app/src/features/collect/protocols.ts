/**
 * @fileoverview 提供采集协议的展示名称与管理页面配置信息。
 */

import { COLLECT_READABLE_PROTOCOLS } from '@dt/contracts'
import type { CollectProtocol, CollectReadableProtocol } from '@dt/contracts'

// 可读采集协议对应的展示标签
const PROTOCOL_LABELS: Record<CollectReadableProtocol, string> = {
  http: 'HTTP / HTTPS',
  modbus_tcp: 'Modbus TCP',
  opcua: 'OPC UA',
  s7: '西门子 S7',
}

// 各采集协议对应的管理页面元信息
export const COLLECT_PROTOCOL_PAGES: Record<
  CollectProtocol,
  { path: string; title: string; subtitle: string; selectionHint: string }
> = {
  opcua: {
    path: '/collect/opcua',
    title: 'OPC UA 采集',
    subtitle: '管理 OPC UA 数据源、浏览地址空间并订阅或轮询采集点位',
    selectionHint:
      '从左侧选择 OPC UA 数据源，查看连接状态、浏览地址空间并管理点位。',
  },
  modbus_tcp: {
    path: '/collect/modbus-tcp',
    title: 'Modbus TCP 采集',
    subtitle: '管理 PLC 连接与寄存器点位，通过只读轮询采集数据',
    selectionHint:
      '从左侧选择 Modbus TCP 数据源，查看连接状态并配置只读寄存器点位。',
  },
  s7: {
    path: '/collect/s7',
    title: '西门子 S7 采集',
    subtitle: '管理西门子 PLC 连接与 DB 块及存储区点位，通过只读轮询采集数据',
    selectionHint:
      '从左侧选择西门子 S7 数据源，查看连接状态并配置只读 DB 块或存储区点位。',
  },
  http: {
    path: '/collect/http',
    title: 'HTTP / HTTPS 采集',
    subtitle: '管理接口请求与认证，从同一份 JSON 响应映射多个采集点位',
    selectionHint:
      '从左侧选择 HTTP / HTTPS 数据源，查看连接状态并通过 JSON 样例配置点位。',
  },
}

/**
 * 返回采集协议的展示名称；未识别的协议原样返回。
 * @param protocol 协议标识
 */
export function protocolLabel(protocol: string): string {
  const known = COLLECT_READABLE_PROTOCOLS.find((one) => one === protocol)
  return known === undefined ? protocol : PROTOCOL_LABELS[known]
}
