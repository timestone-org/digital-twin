/**
 * @fileoverview 使用已部署的大屏组件渲染单份授权文档并输出截图与诊断结果。
 */
import { existsSync } from 'node:fs'
import { text } from 'node:stream/consumers'
import { inspect } from './inspect-dashboard.mjs'
import { chromium } from 'playwright-core'

const origin = 'http://preview.invalid' // 预览页面虚拟源站
const pagePath = '/ai/public/mcp-preview' // 预览页面路由路径
const documentPath = '/api/v1/platform/public-dashboards/mcp-preview' // 文档接口路径
const staticFile = /^\/ai\/(?:assets|draco)\/[A-Za-z0-9_.-]+$/ // 允许访问的静态资源路径
const imagePath = /^\/oss\/(?:images|icons)\/[a-f0-9-]{36}$/i // 允许访问的图片资源路径
const maxFileBytes = 16 * 1024 * 1024 // 单个静态资源大小上限
// 静态资源响应安全策略
const policy = [
  "default-src 'self' data: blob:", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ')

/**
 * 拉取允许访问的静态资源并附加安全响应头。
 * @param source 静态资源请求地址
 */
async function staticResponse(source) {
  const response = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!response.ok || !response.body) throw new Error('静态资源不可用')
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxFileBytes) throw new Error('静态资源过大')
    chunks.push(chunk)
  }
  return {
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    headers: { 'Content-Security-Policy': policy, 'X-Content-Type-Options': 'nosniff' },
    body: Buffer.concat(chunks),
  }
}

/**
 * 拦截浏览器请求并分发授权文档或受限静态资源。
 * @param route 当前拦截的路由请求
 * @param input 渲染任务输入配置
 * @param failures 各类资源加载失败计数表
 */
async function serve(route, input, failures) {
  const request = route.request()
  const url = new URL(request.url())
  if (request.method() !== 'GET' || url.origin !== origin) {
    const kind='blocked_'+request.resourceType()
    failures[kind]=(failures[kind] || 0)+1
    return route.abort()
  }
  if (url.pathname === documentPath) {
    return route.fulfill({ json: { code: 0, message: 'ok', data: input.document, trace_id: '' } })
  }
  const image = imagePath.test(url.pathname) && request.resourceType() === 'image'
  if (!image && !staticFile.test(url.pathname) && url.pathname !== pagePath) return route.abort()
  const path = url.pathname === pagePath ? '/ai/index.html' : url.pathname
  try {
    await route.fulfill(await staticResponse(new URL(path, input.edge)))
  } catch {
    failures[request.resourceType()] = (failures[request.resourceType()] || 0) + 1
    await route.abort().catch(() => {})
  }
}

const input = JSON.parse(await text(process.stdin))
const executablePath = process.env.PLATFORM_MCP_CHROMIUM ||
  (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : chromium.executablePath())
const browser = await chromium.launch({ executablePath, args: [
  '--disable-dev-shm-usage', '--disable-background-networking', '--disable-quic',
  '--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
] })
try {
  const context = await browser.newContext({
    viewport: { width: input.width, height: input.height }, serviceWorkers: 'block',
  })
  const sampleEntries =
    input.sampleValues && typeof input.sampleValues === 'object'
      ? Object.entries(input.sampleValues)
      : []
  /** 标记样本数据已完成下发。 */
  let resolveSamples = () => {}
  const samplesDelivered =
    sampleEntries.length > 0
      ? new Promise(resolve => {
          resolveSamples = resolve
        })
      : Promise.resolve()
  if (sampleEntries.length > 0) {
    await context.routeWebSocket('**/*', socket => {
      let seq = 0
      socket.onMessage(raw => {
        let message
        try {
          message = JSON.parse(String(raw))
        } catch {
          return
        }
        if (message?.action === 'subscribe' && typeof message.topic === 'string') {
          if (typeof message.req_id === 'string') {
            socket.send(
              JSON.stringify({
                type: 'ack',
                req_id: message.req_id,
                action: 'subscribe',
              }),
            )
          }
          seq += 1
          const now = Date.now()
          const items = sampleEntries.map(([nodeKey, value]) => ({
            nodeKey,
            state: 'ok',
            value,
            timestampMs: now,
            quality: 'good',
          }))
          socket.send(
            JSON.stringify({
              type: 'data',
              topic: message.topic,
              ts: new Date(now).toISOString(),
              seq,
              trace_id: '',
              payload: { items },
            }),
          )
          resolveSamples()
        }
      })
    })
  } else {
    await context.routeWebSocket('**/*', socket => socket.close())
  }
  const failures = Object.create(null)
  await context.route('**/*', route => serve(route, input, failures))
  const page = await context.newPage()
  if (input.inspect) await page.emulateMedia({reducedMotion:'reduce'})
  page.setDefaultTimeout(12000)
  await page.goto(origin + pagePath, { waitUntil: 'domcontentloaded' })
  await page.locator('[data-test="public-stage"]').waitFor()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  if (sampleEntries.length > 0) {
    let sampleTimer
    try {
      await Promise.race([
        samplesDelivered,
        new Promise(resolve => {
          sampleTimer = setTimeout(resolve, 1500)
        }),
      ])
    } finally {
      clearTimeout(sampleTimer)
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  if (input.stageOnly) {
    await page.addStyleTag({ content: '[data-test="public-stage"] ~ * { visibility: hidden !important; }' })
  }
  if (input.inspect) {
    await page.addStyleTag({content:'[data-test="public-stage"] *, [data-test="public-stage"] *::before, [data-test="public-stage"] *::after { animation:none !important; transition:none !important; }'})
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  const visual = input.inspect ? await page.evaluate(inspect, input.inspect) : null
  if (input.inspect?.focus_entity_id && !visual.clip) {
    process.stdout.write(JSON.stringify({error:'目标内部设备不可见或位于视口外'}))
  } else if (input.inspect?.focus_node_id && !visual.clip) {
    process.stdout.write(JSON.stringify({error:'目标节点不可见或位于视口外'}))
  } else {
    const png=await page.screenshot({ type:'png', animations:'disabled', timeout:4000, ...(visual?.clip?{clip:visual.clip}:{}) })
    process.stdout.write(visual?JSON.stringify({png:png.toString('base64'),visual:{...visual,asset_failures:failures}}):png)
  }
} finally {
  await browser.close()
}
