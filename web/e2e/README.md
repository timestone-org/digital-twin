# 关键页面无障碍检查

Nightly 使用生产构建扫描登录、个人资料和带合成数据的工作流列表。每页分别在 `dark-tech` 和 `light` 主题下运行，并覆盖 720p、1080p 和 4K UHD 三档视口。用例检查实际路由、页面就绪和主题后才运行 axe。

测试专用 Vite 配置从回环端口提供已构建的 `/ai/` 静态内容，省去生产构建插件的重复编译，也不启动开发代理。Playwright 只放行该预览的静态内容。应用 API 使用本地合成响应，其它 HTTP 和 WebSocket 请求会被拦截。账户、权限和数据均为测试夹具。

任一 `serious` 或 `critical` 违规会使测试失败。 登录页地标和工作流列表中已验证的表头规则复发也会失败。`results/report.json` 记录全部违规和需要人工复核的项，尤其是渐变、透明背景上的文字对比度。Nightly 在报告生成且作业未取消时上传 `web-a11y-<运行次数>`，保留三天，供检查成功和失败后的人工复核。报告只包含合成夹具的扫描结果。

自动扫描覆盖本目录登记的页面状态。完整键盘操作、焦点顺序和其他业务状态需要专门验收。

在 `web/` 下本地运行：

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install --only-shell chromium
pnpm build
pnpm exec playwright test --config e2e/playwright.config.ts
```

## 空调预测业务验收

完成上述生产构建后，在仓库根目录加载隔离的 platform-server 测试数据库配置，运行以下命令。测试数据库需要应用当前迁移。房间、机组、模型和配置均在回滚事务中创建。

```sh
PYTHONPATH="$PWD/server/services/platform-server/tests" \
  server/.venv/bin/python -m pytest -p conftest \
  -c server/services/platform-server/pyproject.toml web/e2e/hvac_browser.py -s
```

Chromium 通过本地测试入口调用真实平台 API。EMS 驱动提供两台同房机组的分钟观测，包含三次关机、四分钟后首次失标及一份近期同步读数。三档浏览器均核对预测耗时、组合不符、开机时间倒推、工作流入口，以及失标点位的单独绑定、重新打开、下发回执和解绑。OPC UA 目录及写值端使用隔离测试节点。截图位于 `web/e2e/results/`。
