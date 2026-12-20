/** @fileoverview 报告展示的宿主注入口，报告请求与权限由应用壳持有。 */
import type { Component } from 'vue'

let host: Component | null = null
/**
 * 安装或清理报告展示宿主组件。
 * @param component 报告展示宿主组件，传 null 时清理
 */
export function configureReportHost(component: Component | null): void {
  host = component
}
/** 读取当前应用安装的报告展示能力。 */
export function reportHost(): Component | null {
  return host
}
