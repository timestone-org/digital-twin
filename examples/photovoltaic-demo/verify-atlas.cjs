/** @fileoverview 在测试项目新建光伏大屏并核对导出结果与浏览器多档视口画面及交互。 */
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { chromium } = require('playwright')

const [input, directory] = process.argv.slice(2)
const base = process.env.DT_TEST_BASE
const project = process.env.DT_TEST_PROJECT
const user = process.env.DT_TEST_USER
const password = process.env.DT_TEST_PASSWORD
if (!input || !directory || !base || !project || !user || !password) {
  throw new Error(
    '请按 README 设置测试地址、项目与登录信息，并传入演示包和截图目录',
  )
}

/**
 * 等待大屏主要元素与图表渲染就绪。
 * @param stage 大屏画布定位器
 */
async function ready(stage) {
  await stage.getByText('阜阳光伏电站', { exact: false }).first().waitFor()
  await stage
    .locator('.geo-map__label-pill--metric strong')
    .filter({ hasText: '110.9' })
    .waitFor()
  for (const [count, last] of [
    [4, '光合辐射'],
    [2, '预测功率'],
  ]) {
    const series = stage.getByRole('img', {
      name: new RegExp('趋势曲线，共 ' + count + ' 条.*' + last + ' 60 个点'),
    })
    await series.waitFor()
    assert.equal(
      ((await series.getAttribute('aria-label'))?.match(/60 个点/g) ?? [])
        .length,
      count,
    )
  }
  await stage.locator('canvas').nth(4).waitFor()
  await stage.evaluate(async () => {
    await document.fonts.ready
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    )
  })
}

/**
 * 校验左右两侧翼面卡片的透视几何尺寸是否符合基准要求。
 * @param stage 大屏画布定位器
 */
async function checkWings(stage) {
  const wings = await stage.evaluate((surface) => {
    const bounds = surface.getBoundingClientRect()
    const scale = 1304 / bounds.width
    const panels = [...surface.querySelectorAll('.dt-module')].filter((el) =>
      el.style.getPropertyValue('--card-projection').includes('rotateY'),
    )
    return panels
      .map((panel) => {
        const rect = panel.getBoundingClientRect()
        const left = rect.left < bounds.left + bounds.width / 2
        /**
         * 测量当前卡片指定角点在页面中的屏幕坐标。
         * @param inner 是否为靠近中轴的内侧角点
         * @param bottom 是否为底部角点
         */
        function corner(inner, bottom) {
          const point = document.createElement('i')
          Object.assign(point.style, {
            position: 'absolute',
            width: '0',
            height: '0',
            left: left === inner ? '100%' : '0',
            top: bottom ? '100%' : '0',
            pointerEvents: 'none',
          })
          panel.append(point)
          const { x, y } = point.getBoundingClientRect()
          point.remove()
          return { x, y }
        }
        const a = corner(false, false),
          b = corner(true, false),
          c = corner(false, true),
          d = corner(true, true)
        return {
          left,
          y: rect.y,
          top: (b.y - a.y) * scale,
          bottom: (d.y - c.y) * scale,
          vertical: Math.max(Math.abs(c.x - a.x), Math.abs(d.x - b.x)) * scale,
          heightRatio: (d.y - b.y) / (c.y - a.y),
        }
      })
      .sort((a, b) => Number(b.left) - Number(a.left) || a.y - b.y)
  })
  const reference = [
    [25, 14],
    [12, 2],
    [0, -11],
    [-12, -24],
    [15, 8],
    [8, 1],
    [0, -7],
    [-9, -15],
  ]
  assert.equal(wings.length, reference.length)
  for (const [index, row] of wings.entries()) {
    assert.ok(row.vertical < 1, '侧边偏离竖直超过 1px')
    assert.ok(
      Math.abs(row.top - reference[index][0]) < 3.5 &&
        Math.abs(row.bottom - reference[index][1]) < 3.5,
      '翼面边缘落差不符 ' + JSON.stringify(row),
    )
    assert.ok(Math.abs(row.heightRatio - (row.left ? 0.92 : 0.95)) < 0.015)
  }
  return wings
}

/**
 * 等待画布就绪并核对视口尺寸后保存当前画面截图。
 * @param page 浏览器页面对象
 * @param stage 大屏画布定位器
 * @param file 截图输出路径
 */
async function capture(page, stage, file) {
  await ready(stage)
  const { w, h, rootW, rootH } = await stage.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return {
      w: rect.width,
      h: rect.height,
      rootW: document.documentElement.scrollWidth,
      rootH: document.documentElement.scrollHeight,
    }
  })
  const { width, height } = page.viewportSize()
  assert.ok(Math.abs(w - width) < 1 && Math.abs(h - height) < 1)
  assert.deepEqual([rootW, rootH], [width, height])
  return stage.screenshot({
    path: file,
    animations: 'disabled',
    style:
      '[data-test="close-preview"], .dashboard-back {visibility:hidden !important}',
  })
}

/**
 * 计算两张截图之间的显著差异像素占比。
 * @param page 浏览器页面对象
 * @param first 首张截图数据
 * @param second 对比截图数据
 */
async function compare(page, first, second) {
  return page.evaluate(
    async ([a, b]) => {
      /**
       * 解码图像数据并返回像素数组。
       * @param base64 图像编码内容
       */
      async function pixels(base64) {
        const bitmap = await createImageBitmap(
          await (await fetch('data:image/png;base64,' + base64)).blob(),
        )
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const ctx = canvas.getContext('2d')
        ctx.drawImage(bitmap, 0, 0)
        bitmap.close()
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data
      }
      const left = await pixels(a),
        right = await pixels(b)
      let changed = 0
      for (let i = 0; i < left.length; i += 4) {
        if (
          Math.max(
            Math.abs(left[i] - right[i]),
            Math.abs(left[i + 1] - right[i + 1]),
            Math.abs(left[i + 2] - right[i + 2]),
          ) > 24
        )
          changed++
      }
      return changed / (left.length / 4)
    },
    [first.toString('base64'), second.toString('base64')],
  )
}

/**
 * 依次触发大屏的关键弹窗入口与悬停交互以验证联动行为。
 * @param page 浏览器页面对象
 * @param stage 大屏画布定位器
 */
async function exercise(page, stage) {
  await stage
    .getByRole('button', { name: '阜阳光伏电站' })
    .locator('.geo-map__label-pill')
    .click()
  const dialog = stage.getByRole('dialog')
  await dialog.getByText('12#逆变器', { exact: true }).scrollIntoViewIfNeeded()
  await dialog.getByRole('button', { name: '关闭' }).click()
  for (const [name, expected] of [
    ['发电指标', '累计发电量'],
    ['气象监测', '环境温度'],
    ['楼宇明细', '2#办公楼'],
  ]) {
    await stage.getByRole('button', { name, exact: true }).click()
    await dialog.getByText(expected, { exact: true }).first().waitFor()
    await dialog.getByRole('button', { name: '关闭' }).focus()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await stage.locator('canvas').first().hover()
  await page.mouse.move(0, 0)
}

/**
 * 创建临时演示数据集并将大屏载荷中的绑定重写为新数据集键。
 * @param api 平台接口调用函数
 * @param payload 待导入的大屏导出载荷
 */
async function seedDataset(api, payload) {
  const fixture = JSON.parse(
    await fs.readFile(path.join(__dirname, 'test-data.json'), 'utf8'),
  )
  const code = 'pv_qa_' + randomUUID().replaceAll('-', '').slice(0, 12)
  const bindings = payload.nodes.flatMap((node) => node.bindings)
  const prefix = 'ds:' + fixture.table.code + ':'
  assert.ok(
    bindings.length &&
      bindings.every(
        (b) =>
          b.source_kind === 'dataset' &&
          b.detail_json.dataset_key.startsWith(prefix),
      ),
    '验收使用演示数据包',
  )
  const table = await api('dataset-tables', {
    ...fixture.table,
    code,
    name: '光伏重建验收 ' + code,
  })
  for (const column of fixture.columns)
    await api('dataset-tables/' + table.id + '/columns', column)
  for (const row of fixture.records)
    await api('dataset-tables/' + table.id + '/records', row)
  for (const binding of bindings)
    binding.detail_json.dataset_key =
      'ds:' + code + ':' + binding.detail_json.dataset_key.slice(prefix.length)
  return code
}

/**
 * 切换背景配置并保存刷新，验证配置已持久化且可回显。
 * @param page 浏览器页面对象
 * @param value 目标背景选项名称
 * @param stored 期望保存的背景标识
 * @param readExport 读取最新导出配置的函数
 */
async function verifySave(page, value, stored, readExport) {
  const field = page
    .locator('[data-test="chrome-background"]')
    .getByRole('combobox')
  await field.click()
  await page.getByRole('option', { name: value, exact: true }).click()
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && r.url().includes('/dashboards/'),
  )
  await page.locator('[data-test="save"]').click()
  assert.ok((await saved).ok())
  await page.reload()
  assert.equal((await readExport()).theme_json.__background, stored)
  assert.equal(await field.innerText().then((t) => t.trim()), value)
}

/**
 * 通过工作台页面导入大屏配置并返回新建的大屏信息。
 * @param page 浏览器页面对象
 * @param token 登录访问令牌
 * @param payload 待导入的大屏载荷
 */
async function importFromWorkbench(page, token, payload) {
  let projectName
  for (let n = 1; !projectName; n++) {
    const response = await page.request.get(
      base + '/api/v1/platform/dashboard-projects',
      {
        params: { page: n, size: 100 },
        headers: { Authorization: 'Bearer ' + token },
      },
    )
    assert.ok(response.ok())
    const list = (await response.json()).data
    projectName = list.items.find((row) => row.id === project)?.name
    assert.ok(projectName || n * list.size < list.total, '未找到测试项目')
  }
  await page.goto(base + '/ai/')
  await page
    .locator('[data-test="project-row"]')
    .filter({ has: page.getByText(projectName, { exact: true }) })
    .click()
  await page.locator('[data-test="open-import"]').click()
  const dialog = page.getByRole('dialog', { name: '导入大屏' })
  await dialog.locator('input[type=file]').setInputFiles({
    name: '光伏省域大屏.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(payload)),
  })
  await dialog.getByLabel('导入后的名称').fill(payload.name + ' · 重建验收')
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' && r.url().endsWith('/dashboards:import'),
  )
  await dialog.getByRole('button', { name: '导入', exact: true }).click()
  const response = await saved
  assert.ok(response.ok(), '导入返回 HTTP ' + response.status())
  const created = (await response.json()).data
  assert.equal(created.project_id, project)
  return created
}

/** 执行光伏大屏导入、导出校验、多视口截图比对与配置保存验证。 */
async function verify() {
  const payload = JSON.parse(await fs.readFile(input, 'utf8'))
  await fs.mkdir(directory, { recursive: true })
  const browser = await chromium.launch({
    channel: process.env.DT_TEST_BROWSER || 'chrome',
  })
  try {
    const page = await browser.newPage({
      reducedMotion: 'reduce',
      deviceScaleFactor: 1,
    })
    const failures = []
    page.on('pageerror', (e) => failures.push(e.message))
    await page.goto(base + '/ai/login')
    await page.locator('input:not([type=password])').first().fill(user)
    await page.locator('input[type=password]').fill(password)
    await page.locator('input[type=password]').press('Enter')
    await page.waitForURL((url) => !url.pathname.endsWith('/login'))
    const token = await page.evaluate(() =>
      localStorage.getItem('dt.auth.access_token'),
    )
    /**
     * 向平台服务发送带认证信息的写入请求并返回响应数据。
     * @param suffix 接口相对路径
     * @param body 请求体载荷
     */
    async function api(suffix, body) {
      const response = await page.request.post(
        base + '/api/v1/platform/' + suffix,
        {
          data: body,
          headers: {
            Authorization: 'Bearer ' + token,
            'Idempotency-Key': randomUUID(),
          },
        },
      )
      assert.ok(response.ok(), suffix + ' HTTP ' + response.status())
      return (await response.json()).data
    }
    const datasetCode = await seedDataset(api, payload)
    const created = await importFromWorkbench(page, token, payload)
    assert.deepEqual(created.unresolved_bindings, [])
    const exported = await api('dashboards/' + created.id + ':export', {
      include_point_bindings: true,
    })
    assert.deepEqual(exported.chrome_json, payload.chrome_json)
    assert.deepEqual(exported.theme_json, payload.theme_json)
    assert.equal(exported.nodes.length, payload.nodes.length)
    const byKey = new Map(exported.nodes.map((node) => [node.client_key, node]))
    for (const node of payload.nodes) {
      const saved = byKey.get(node.client_key)
      for (const key of [
        'parent_key',
        'module_type',
        'x',
        'y',
        'w',
        'h',
        'z_index',
        'is_visible',
        'config_json',
      ])
        assert.deepEqual(saved[key], node[key], node.client_key + '.' + key)
      assert.equal(saved.bindings.length, node.bindings.length)
      for (const binding of node.bindings) {
        const actual = saved.bindings.find(
          (b) => b.field_key === binding.field_key,
        )
        for (const [key, value] of Object.entries(binding))
          assert.deepEqual(actual[key], value)
      }
    }
    const url = base + '/ai/dashboards/' + created.id
    const result = {
      url,
      datasetCode,
      nodes: created.nodes.length,
      bindings: exported.nodes.flatMap((n) => n.bindings).length,
      viewports: [],
    }
    await fs.writeFile(
      path.join(directory, 'verification.json'),
      JSON.stringify(result, null, 2),
    )
    await page.clock.setFixedTime(new Date())
    for (const height of [720, 1080, 2160]) {
      await page.setViewportSize({ width: (height * 16) / 9, height })
      await page.goto(url)
      const stage = page.locator('[data-test="dashboard-stage"]')
      const runtime = await capture(
        page,
        stage,
        path.join(directory, '运行-' + height + '.png'),
      )
      if (height === 1080) {
        const golden = await fs.readFile(path.join(__dirname, 'atlas-1080.png'))
        const drift = await compare(page, runtime, golden)
        result.baselineChangedPixelFraction = drift
        assert.ok(drift < 0.01, '1080p 与验收基准差异超过 1%')
      }
      const edges = await checkWings(stage)
      assert.equal(await stage.locator('.contour-frame').count(), 9)
      const gauge = stage.locator('.gc-value').filter({ hasText: '85.57' })
      assert.ok(
        await gauge.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        '仪表读数被截断',
      )
      await exercise(page, stage)
      await page.goto(url + '/edit')
      await page.locator('[data-test="preview"]').click()
      const preview = page
        .getByRole('dialog', { name: '预览' })
        .locator('.dt-dashboard-stage')
      const image = await capture(
        page,
        preview,
        path.join(directory, '预览-' + height + '.png'),
      )
      await exercise(page, preview)
      await page.locator('[data-test="close-preview"]').click()
      await page.screenshot({
        path: path.join(directory, '编辑-' + height + '.png'),
      })
      const changed = await compare(page, runtime, image)
      console.log(height, '预览与运行页像素差异比例', changed)
      result.viewports.push({ height, changedPixelFraction: changed, edges })
      await fs.writeFile(
        path.join(directory, 'verification.json'),
        JSON.stringify(result, null, 2),
      )
      assert.ok(changed < 0.001, '画布可见像素差异达到 0.1%')
    }
    /** 导出当前新建大屏的配置及点位绑定。 */
    const readExport = () =>
      api('dashboards/' + created.id + ':export', {
        include_point_bindings: true,
      })
    await verifySave(page, '纯色', 'solid', readExport)
    await verifySave(page, '深海透视网格', 'atlas', readExport)
    assert.deepEqual(failures, [])
    result.savedAndReloaded = true
    result.browserErrors = failures
    await fs.writeFile(
      path.join(directory, 'verification.json'),
      JSON.stringify(result, null, 2),
    )
  } finally {
    await browser.close()
  }
}
verify().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
