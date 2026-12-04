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
