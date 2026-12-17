# 本地改动说明（相对上游 fork）

本文档只记录本 fork 相对上游 `billion-context-pi-lean` 的本地改动、行为差异、验证结果和已知边界；不修改上游原有 README / CHANGELOG / MAINTENANCE 等文档。

## 背景问题

Pi 1.x 的 `context` 钩子不包含 system 消息；只要某个 `context` 处理器返回了重建后的消息列表，Pi 就会把当前 prompt sections 与工具声明重新合并成一条 leading system message。这会导致：

- 对话中段的 system 补丁（例如小满修改 SOUL/OPEN 后发送的 `Updated system prompt section "soul"`）被合并进 head；
- 后续修改直接改写 head，增量提示词缓存前缀失效；
- `/xiaoman flatten` 在存在 billion-context 时无法体现预期效果。

## 改动文件

| 文件 | 改动 |
|---|---|
| `src/index.ts` | 上下文转换抽成内部 `transform`；Pi 1.x 上懒切换到 `context_with_system`，旧宿主保留 `context` 路径；记录每条出站消息的来源 entry id（`origins`），在完整 transcript 路径下把原 system 消息插回重建后的对话。 |
| `src/messages.ts` | `coreOutToAgentMessages` 增加可选 `origins` 输出参数，记录每条生成消息来自哪个 session entry（split tool call 归到 `baseId`）。 |
| `src/outbound.ts` | `prepareHistoryForSend` 维护并返回与 `messages` 等长的 `origins`；合成恢复提示对应 `undefined`。 |
| `src/system-passthrough.ts` | 新增 `reinsertHostSystemMessages`，按输入 transcript 中 system 消息前后的可见消息位置映射到 `entries` 中的 entry，保持原位置或锚定到下一个存活 entry。 |
| `tests/system-passthrough.test.ts` | 新增原位保留、压缩后锚定、时间消息位置、无 system 时保持原引用等回归测试。 |
| `tests/outbound.test.ts` | 新增 origins 对齐和合成恢复提示 `undefined` 的回归测试。 |
| `dist/*` | 按仓库约定重新构建并提交源码对应的 dist 产物。 |

## 行为差异

### 1. Pi 1.x 使用 `context_with_system`

- 正常启动时，第一次请求仍会走旧的 `context` 路径（此时通常还没有中段补丁）；`context_with_system` 首次触发后置位，后续请求只走完整 transcript 路径，`context` 处理器直接返回。
- 完整 transcript 路径中，只把非 system 消息交给原有的历史重建、压缩、nudge 与工具配对清理流程；最后把原输入中的 system 消息重新插回。
- 如果宿主不发出 `context_with_system`（旧 Pi），则永远停留在旧 `context` 路径，行为与修改前一致。

### 2. system 消息重插规则

- 输入中位于某条 system 消息之前的可见消息数量，映射到 `entries` 中第同样数量条可见 entry 的位置。
- 没有压缩时，head 与所有中段补丁保持原始相对位置；小满插入的时间 system 消息（不在 session entries 中）也能落在最后一条 user 前。
- 某些 entry 被压缩掉时，补丁锚定到其后第一个存活的输出消息；如果没有后续消息，则放在末尾（合成消息/live tail 之前）。
- 输出消息来源通过 `WeakMap`/引用对齐跟踪到 `finalizeOutboundMessages` 之后；`runtime.setLastSentMessages` 仍只保存会话消息，不包含 system 消息，保持摘要模型前缀逻辑不变。

### 3. 不支持中段 system 的模型

当模型配置 `supportsMidConvoSystemMessages=false` 时，Pi 会在 provider 转换阶段把后续 system 消息折叠进 leading system message；本地实测 xiaoman + billion-context 组合不会报错，内容随 head 更新。

## 验证结果

- `npm run typecheck`：通过。
- `npm run build`：通过，dist 已更新。
- `npm run typecheck:lean`：通过。
- `npm run test:lean`：27/27 通过。
- 相关单测 `tests/outbound.test.ts`、`tests/system-passthrough.test.ts`：20/20 通过。
- 全量 `npm test`：806 通过，2 个失败为 Windows 下创建 symlink 的既有环境权限问题（`EBADF`），与本次改动无关。
- 本地真实 Pi + 小满 + billion-context（本地 mock provider，不发外网请求）集成验证：
  - 两种扩展加载顺序（xiaoman 先 / billion-context 先）均通过；
  - 改 SOUL-B 后请求中保留 `soul-A` head + 中段 `Updated system prompt section "soul"` 补丁；
  - 执行 `/xiaoman flatten` 后旧补丁折进 head；
  - 再改 SOUL-C 后继续出现新的中段补丁。

## 审查结论与已知边界

1. **正确性**：核心行为与目标一致；压缩、摘要内联、reasoning 丢弃、退化折叠、live tail 等阶段都保持 origins 与消息一一对齐，单测与集成验证通过。
2. **兼容性**：旧 Pi 宿主走原有 `context` 路径；Pi 0.83 dev 类型没有 `context_with_system`，通过类型断言兼容，类型检查通过；模型不支持中段 system 时由 Pi provider 层折叠。
3. **首次请求/热重载**：由于采用懒检测，扩展每次启动后的第一轮请求会先走旧 `context` 路径。全新会话第一轮没有补丁，无影响；若在已有中段补丁的会话中热重载扩展，该轮会被 Pi 合并成 head（语义仍正确，但该次缓存前缀会重建一次），后续请求恢复增量。
4. **前置扩展假设**：`reinsertHostSystemMessages` 按“输入可见消息数量 ↔ entries 中可见 entry 顺序”对齐，假设更早执行的 `context_with_system` 处理器只改写 system 消息，不新增、删除或重排普通对话消息；当前小满扩展满足该假设。
5. **尾部合成消息边界**：输入中位于所有可见消息之后的 system 消息阈值记为 `Infinity`，会落在末尾合成消息/live tail 之前；常规场景（system 时间/补丁在最后一条 user 前）不受影响。

## 构建与发布改动（fork 特有）

### 1. 包名与元信息

- npm 包名改为 `@moonqianqiu/billion-context-pi-lean`。
- `package.json` 的 `homepage`、`repository`、`bugs` 指向 fork `moonqianqiu/billion-context-pi-lean`。
- `package.json` 与 `package-lock.json` 的版本号继续保留 `0.5.2`，与上游版本保持一致，便于判断当前代码对应的上游版本。
- 上游原有文档不改动。

### 2. GitHub Actions 精简

- `ci.yml`：保留 `ubuntu-latest` 和 `windows-latest`，只跑 Node 24；`dist/` 一致性检查只在 Linux job 执行。
- `e2e.yml`：只保留 `ubuntu-latest` 的真实 Pi 场景（Node 22，覆盖最低 LTS）；移除 Windows E2E 和 Docker job。
- 所有 workflow 升级到 `actions/checkout@v7`、`actions/setup-node@v7`（Node 24 runtime），避免 Node 20 deprecated 警告。
- `Dockerfile.e2e` 暂时保留，供本地手动构建使用，不再由 CI 执行。

### 3. npm 发布 workflow

- 新增 `.github/workflows/publish.yml`，在推送 `v*` tag 时触发。
- 使用 npm Trusted Publisher（GitHub OIDC，`id-token: write`），不保存长期 `NPM_TOKEN`。
- 发布前校验 tag（去掉前缀 `v`）与 `package.json` 版本一致，并执行 `npm ci`、`npm run check`。
- 发布命令显式指定官方 registry：
  ```bash
  npm publish --access public --provenance
  ```
  并通过环境变量 `NPM_CONFIG_REGISTRY=https://registry.npmjs.org` 与 `actions/setup-node` 的 `registry-url` 固定到官方源，避免使用本机配置的 npmmirror 镜像。

### 4. 跨平台构建一致性

- `.gitattributes` 固定 `src/**` 使用 LF，避免 Windows 的 CRLF 导致 esbuild 生成不同的 chunk 哈希。
- 重新构建后的 `dist` 使用 Linux/Windows 一致的 chunk 名 `chunk-2JDUNOKK.js`，Linux CI 的 `dist/` 一致性检查可通过。

### 5. 首次手动发布与 Trusted Publisher 配置

Trusted Publisher 需要 npm 上已存在该包后才能配置，因此第一次需手动发布：

```bash
npm login --registry=https://registry.npmjs.org
npm publish --registry=https://registry.npmjs.org --access public
```

首次发布后，在 npmjs.com 的包设置中配置 Trusted Publisher：

- Owner：`moonqianqiu`
- Repository：`billion-context-pi-lean`
- Workflow：`publish.yml`

之后推送版本匹配的 `vX.Y.Z` tag 即可由 `publish.yml` 自动发布。注意 npm 不允许覆盖已发布版本，后续再次发布时 `package.json` 版本号必须递增。