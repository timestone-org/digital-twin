/**
 * @fileoverview 使用已部署的大屏组件渲染单份授权文档，支持隔离交互步骤、受控 3D 模型预览与固定时钟视觉诊断。
 */
import { existsSync } from 'node:fs'
import { text } from 'node:stream/consumers'
import { inspect } from './inspect-dashboard.mjs'
import { chromium } from 'playwright-core'

const origin = 'http://preview.invalid' // 预览页面虚拟源站
const pagePath = '/ai/public/mcp-preview' // 预览页面路由路径
const publicDocPrefix = '/api/v1/platform/public-dashboards/' // 公开文档接口前缀
const documentPath = publicDocPrefix + 'mcp-preview' // 主预览文档接口路径
const staticFile = /^\/ai\/(?:assets|draco)\/[A-Za-z0-9_.-]+$/ // 允许访问的静态资源路径
const imagePath = /^\/oss\/(?:images|icons)\/[a-f0-9-]{36}$/i // 允许访问的图片资源路径
const modelPath = /^\/oss\/(?:models|textures|effects)\/[A-Za-z0-9_./-]+$/i // 受控 3D 测试模型与贴图资源路径
const maxFileBytes = 16 * 1024 * 1024 // 单个静态资源大小上限
const maxModelBytes = 64 * 1024 * 1024 // 单个受控 3D 模型资源大小上限
const policy = [
  "default-src 'self' data: blob:",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

/**
 * 拉取允许访问的静态或受控模型资源并附加安全响应头。
 * @param source 静态资源请求地址
 * @param limitBytes 允许读取的最大字节数
 */
async function staticResponse(source, limitBytes = maxFileBytes) {
  const response = await fetch(source, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok || !response.body) throw new Error('静态资源不可用')
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limitBytes) throw new Error('静态资源过大')
    chunks.push(chunk)
  }
  return {
    contentType:
      response.headers.get('content-type') || 'application/octet-stream',
    headers: {
      'Content-Security-Policy': policy,
      'X-Content-Type-Options': 'nosniff',
    },
    body: Buffer.concat(chunks),
  }
}

/**
 * 拦截浏览器请求并分发授权文档、隔离跨屏文档或受限静态与测试模型资源。
 * @param route 当前拦截的路由请求
 * @param input 渲染任务输入配置
 * @param failures 各类资源加载失败计数表
 * @param modelFailures 3D 模型与贴图加载失败明细列表
 */
async function serve(route, input, failures, modelFailures) {
  const request = route.request()
  const url = new URL(request.url())
  if (request.method() !== 'GET' || url.origin !== origin) {
    const kind = 'blocked_' + request.resourceType()
    failures[kind] = (failures[kind] || 0) + 1
    return route.abort()
  }
  if (url.pathname === documentPath) {
    return route.fulfill({
      json: { code: 0, message: 'ok', data: input.document, trace_id: '' },
    })
  }
  if (url.pathname.startsWith(publicDocPrefix)) {
    const token = url.pathname.slice(publicDocPrefix.length)
    const linked = input.linkedDocuments?.[token]
    if (linked) {
      return route.fulfill({
        json: { code: 0, message: 'ok', data: linked, trace_id: '' },
      })
    }
    return route.fulfill({
      status: 404,
      json: {
        code: 40401,
        message: '目标大屏未发布或不在隔离白名单内',
        data: null,
        trace_id: '',
      },
    })
  }
  const allowModel = Boolean(input.twin3d?.allow_model_assets)
  const isModelAsset = allowModel && modelPath.test(url.pathname)
  const isImage =
    imagePath.test(url.pathname) && request.resourceType() === 'image'
  const isPublicPage = url.pathname.startsWith('/ai/public/')
  if (
    !isImage &&
    !isModelAsset &&
    !staticFile.test(url.pathname) &&
    !isPublicPage
  ) {
    if (modelPath.test(url.pathname)) {
      modelFailures.push({
        path: url.pathname,
        reason: 'isolated_model_blocked',
      })
    }
    return route.abort()
  }
  const path = isPublicPage ? '/ai/index.html' : url.pathname
  try {
    const limit = isModelAsset ? maxModelBytes : maxFileBytes
    await route.fulfill(await staticResponse(new URL(path, input.edge), limit))
  } catch (err) {
    failures[request.resourceType()] =
      (failures[request.resourceType()] || 0) + 1
    if (isModelAsset) {
      modelFailures.push({
        path: url.pathname,
        reason: String(err?.message || 'load_failed'),
      })
    }
    await route.abort().catch(() => {})
  }
}

/**
 * 采集隔离页面当前的弹窗可见性、可见节点列表与路由句柄快照。
 * @param page 当前 Playwright 页面对象
 */
async function readDomState(page) {
  return page.evaluate(() => {
    const modal = document.querySelector('.dt-node-modal[role="dialog"]')
    const titleEl = modal?.querySelector('.dt-node-modal__title')
    const visibleNodeIds = [
      ...document.querySelectorAll('[data-dashboard-node-id]'),
    ]
      .filter(el => {
        const rect = el.getBoundingClientRect()
        const css = getComputedStyle(el)
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          css.display !== 'none' &&
          css.visibility !== 'hidden'
        )
      })
      .map(el => el.dataset.dashboardNodeId)
    const canvases = [...document.querySelectorAll('canvas')]
    return {
      modal_visible: Boolean(modal),
      modal_title: titleEl ? (titleEl.textContent || '').trim() : '',
      visible_node_ids: visibleNodeIds,
      pathname: location.pathname,
      canvas_count: canvases.length,
    }
  })
}

/**
 * 按顺序执行受支持的只读交互步骤并记录每步状态与可选截图。
 * @param page 当前 Playwright 页面对象
 * @param steps 交互步骤数组
 * @param captureScreenshots 是否为每步采集 PNG 截图
 */
async function runInteractionSteps(page, steps, captureScreenshots) {
  const initial = await readDomState(page)
  const results = []
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    let status = 'ok'
    let error = null
    try {
      if (step.action === 'click_node' && step.node_id) {
        await page
          .locator(`[data-dashboard-node-id="${step.node_id}"]`)
          .first()
          .click({ timeout: 3000 })
      } else if (step.action === 'select_value' && step.node_id) {
        const scope = page
          .locator(`[data-dashboard-node-id="${step.node_id}"]`)
          .first()
        const byValue = scope.locator(`[data-value="${step.value || ''}"]`)
        if ((await byValue.count()) > 0) {
          await byValue.first().click({ timeout: 3000 })
        } else if (step.value) {
          await scope.getByText(step.value, { exact: false }).first().click({
            timeout: 3000,
          })
        }
      } else if (step.action === 'press_escape') {
        await page.keyboard.press('Escape')
      } else if (step.action === 'close_modal') {
        await page.locator('.dt-node-modal__close').first().click({
          timeout: 3000,
        })
      } else {
        status = 'blocked'
        error = '不支持的非只读交互步骤'
      }
      await page.evaluate(
        () =>
          new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
    } catch (caught) {
      status = 'error'
      error = String(caught?.message || caught)
    }
    const state = await readDomState(page)
    const restored =
      !state.modal_visible &&
      JSON.stringify(state.visible_node_ids) ===
        JSON.stringify(initial.visible_node_ids)
    const entry = {
      step_index: index,
      action: step.action,
      node_id: step.node_id || null,
      status,
      error,
      ...state,
      is_restored_to_initial: restored,
    }
    if (captureScreenshots) {
      const png = await page.screenshot({
        type: 'png',
        animations: 'disabled',
        timeout: 4000,
      })
      entry.png = png.toString('base64')
    }
    results.push(entry)
  }
  return results
}

const input = JSON.parse(await text(process.stdin))
const executablePath =
  process.env.PLATFORM_MCP_CHROMIUM ||
  (existsSync('/usr/bin/chromium')
    ? '/usr/bin/chromium'
    : chromium.executablePath())
const browser = await chromium.launch({
  executablePath,
  args: [
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-quic',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  ],
})
try {
  const context = await browser.newContext({
    viewport: { width: input.width, height: input.height },
    serviceWorkers: 'block',
  })
  if (input.fixedClockIso) {
    const fixedMs = Date.parse(input.fixedClockIso)
    if (Number.isFinite(fixedMs)) {
      await context.addInitScript(ts => {
        const RealDate = Date
        class FixedDate extends RealDate {
          constructor(...args) {
            if (args.length === 0) super(ts)
            else super(...args)
          }
          static now() {
            return ts
          }
        }
        window.Date = FixedDate
      }, fixedMs)
    }
  }
  const sampleEntries =
    input.sampleValues && typeof input.sampleValues === 'object'
      ? Object.entries(input.sampleValues)
      : []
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
        if (
          message?.action === 'subscribe' &&
          typeof message.topic === 'string'
        ) {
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
          const now = input.fixedClockIso
            ? Date.parse(input.fixedClockIso)
            : Date.now()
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
  const modelFailures = []
  await context.route('**/*', route =>
    serve(route, input, failures, modelFailures),
  )
  const page = await context.newPage()
  if (input.inspect || input.fixedClockIso) {
    await page.emulateMedia({ reducedMotion: 'reduce' })
  }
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
    await page.evaluate(
      () =>
        new Promise(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    )
  }
  if (input.stageOnly) {
    await page.addStyleTag({
      content: '[data-test="public-stage"] ~ * { visibility: hidden !important; }',
    })
  }
  if (input.inspect || input.fixedClockIso) {
    await page.addStyleTag({
      content:
        '[data-test="public-stage"] *, [data-test="public-stage"] *::before, [data-test="public-stage"] *::after { animation:none !important; transition:none !important; }',
    })
    await page.evaluate(
      () =>
        new Promise(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    )
  }
  const interactionResults =
    Array.isArray(input.interactions) && input.interactions.length > 0
      ? await runInteractionSteps(
          page,
          input.interactions,
          Boolean(input.captureInteractionScreenshots),
        )
      : null
  const visual = input.inspect ? await page.evaluate(inspect, input.inspect) : null
  if (input.inspect?.focus_entity_id && !visual.clip) {
    process.stdout.write(
      JSON.stringify({ error: '目标内部设备不可见或位于视口外' }),
    )
  } else if (input.inspect?.focus_node_id && !visual.clip) {
    process.stdout.write(
      JSON.stringify({ error: '目标节点不可见或位于视口外' }),
    )
  } else {
    const png = await page.screenshot({
      type: 'png',
      animations: 'disabled',
      timeout: 4000,
      ...(visual?.clip ? { clip: visual.clip } : {}),
    })
    const packet =
      visual || interactionResults || input.twin3d
        ? {
            png: png.toString('base64'),
            visual: {
              ...(visual || {}),
              asset_failures: failures,
              ...(input.twin3d
                ? {
                    twin3d_diagnostics: {
                      allow_model_assets: Boolean(
                        input.twin3d.allow_model_assets,
                      ),
                      camera_id: input.twin3d.camera_id || null,
                      animation_time_s:
                        input.twin3d.animation_time_s ?? null,
                      model_failures: modelFailures,
                    },
                  }
                : {}),
            },
            ...(interactionResults
              ? { interactions: interactionResults }
              : {}),
          }
        : null
    process.stdout.write(packet ? JSON.stringify(packet) : png)
  }
} finally {
  await browser.close()
}
