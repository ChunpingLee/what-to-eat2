# 最想吃啥（微信小程序）

一款「私人美食种草库 + 10 秒帮你拍板」微信小程序。用户可通过截图 AI 提取、文案提取、分享链接或站内搜索建立个人想吃清单，记录仅自己可见的红黑榜、必点菜与私密笔记；首页提供列表/地图双视图与本地快照秒开；「帮你挑」提供 8 大日常决策场景、高频快捷筛选胶囊与底部抽屉、10 秒随机拍板及透明推荐理由。

门店公共数据基于高德 Web 服务 API 与可选腾讯位置服务融合，公共特征由后台按需结构化整理并强缓存复用。不读取美团/大众点评账号收藏，不抓取任何非公开榜单，不做公开 UGC 社区。

## 功能特性

- **收藏优先首页**：附近收藏严格按距离升序排列；支持列表/地图双视图、全部/想去吃/红榜/避雷状态筛选与全部/1/3/5/10 公里范围切换；本地非敏感展示快照实现冷启动秒开与后台静默刷新。
- **自动城市与全城搜店**：结合逆地理编码自动填充当前城市，支持按门店名/关键词全城检索与同名多分店批量勾选收藏。
- **AI 截图 / 文案 / 链接多维导入**：支持相册截图多模态识别（解析后即时删除临时云端图片）、长文案提取以及美团/大众点评/高德分享链接白名单安全解析，一键入库并自动预填推荐菜与理由。
- **场景化「帮你挑」**：8 大日常决策场景（午饭快吃、一个人吃、犒劳自己、朋友聚餐、约会氛围、深夜觅食、想吃里挑、随机盲盒）、顶部快捷胶囊（范围/出行/预算）+ 底部半屏抽屉、「不想吃」屏蔽、「换一批」、「🎲 替我拍板」以及异步公共招牌菜/口碑特征富化。
- **完整个人美食资产**：详情页清晰区隔「公开门店信息」与「仅本人可见的我的美食笔记」；「我的」页展示个人想吃/已打卡/红榜/避雷资产统计。
- **单店脱敏分享与账号注销**：分享路径仅携带 `v=1` 和 `poiId`；设置页二次确认后以事务锁 + 分页删除清除云端全部个人数据并同步清理本地快照与主题偏好。
- **V3 双主题与流线型交互**：提供「暖纸杂志 / 多巴胺贴纸」两套完整主题视觉一键即时切换；瘦身胶囊悬浮底栏、一体单行搜店栏、详情/批量入库吸底操作栏及弹出式「替我拍板」抽签交互。

## 技术栈

- **客户端**：微信原生小程序（TypeScript），地图与定位使用微信内置能力
- **后端**：微信云开发 CloudBase 云函数（Node.js 16 运行时，`@cloudbase/node-sdk` 3.x）
- **数据源**：高德 Web 服务 API（关键字搜索、周边搜索、步行/骑行/驾车路线规划）
- **测试**：Vitest

## 目录结构

```
miniprogram/            小程序客户端
  pages/                home（收藏首页）、import（链接导入）、place-search（搜索门店）、
                        recommend（附近推荐）、place-detail（门店详情）、settings（设置）
  components/           branch-picker 多分店勾选组件
  services/             云函数调用封装（cloud.ts）、定位与手选地点（location.ts）、首页本地快照缓存（home-cache.ts）
  shared/               客户端侧共享类型与工具
cloudfunctions/         云函数，每个目录是独立 npm 包（index.ts 源码，dist/ 或 index.js 构建产物）
  shared/               跨函数共享：CloudBase SDK 形状校验、Node 16 HTTPS JSON 客户端、双源融合、AI 客户端与日配额熔断等
src/                    领域模型（推荐打分、场景预设、理由生成、收藏、分享、地理）
cloudbase/              数据库安全规则（database.rules.json）与部署脚本（deploy-rules.js）
tests/                  Vitest 测试：cloudfunctions/、miniprogram/、cloudbase/、domain/
docs/                   设计规格、发布验收清单、提审功能清单、隐私数据台账
```

## 云函数

| 函数 | 职责 | 环境变量 | 建议超时 |
| --- | --- | --- | --- |
| `favorites` | 当前用户收藏读取、批量新增（支持个人笔记/AI 预填）、状态与红黑榜更新、删除 | — | 10 秒 |
| `place-search` | 高德关键字/周边搜索、城市逆地理编码、可选腾讯 LBS 双源融合，写 `place_search_cache` 与 `places` | `AMAP_WEB_KEY`、`QQMAP_WEB_KEY`（可选） | 15 秒 |
| `place-routes` | 批量路线时间计算（骑行逐条）与步行/驾车距离测量批量接口 | `AMAP_WEB_KEY`、`AMAP_ROUTE_QPS` | 15 秒 |
| `link-import` | 分享链接域名白名单校验、安全解析、全城 fallback POI 匹配 | `AMAP_WEB_KEY` | 15 秒 |
| `ai-import` | 截图多模态/文本结构化提取、日配额校验、临时截图 `finally` 清理、POI 匹配 | `AMAP_WEB_KEY`、`AI_API_BASE`、`AI_API_KEY`、`AI_VISION_MODEL`、`AI_TEXT_MODEL`、`AI_DAILY_BUDGET_LIMIT` | 30 秒 |
| `place-enrich` | 公共门店按需 AI 特征摘要生成（14 天 TTL 缓存）与可选双源融合 | `QQMAP_WEB_KEY`、`AI_API_BASE`、`AI_API_KEY`、`AI_TEXT_MODEL`、`AI_DAILY_BUDGET_LIMIT` | 20 秒 |
| `recommend` | 8 大场景与筛选候选生成、个人红黑榜/不想吃反馈联动打分及「拍板/屏蔽」事件写入 | `AMAP_WEB_KEY`、`AMAP_ROUTE_QPS` | 20 秒 |
| `share-place` | 按 `poiId` 从公共 `places` 投影公开字段及公共 `enrichment`（严禁返回任何个人笔记） | — | 10 秒 |
| `delete-account` | 账号注销：事务锁 + 分页删除个人数据及残留云存储临时文件 | — | 30 秒 |

## 数据库集合

| 集合 | 用途 | 客户端权限 |
| --- | --- | --- |
| `users` | 用户状态与偏好 | 仅创建者可读，不可直写 |
| `favorites` | 收藏、想吃/吃过状态、红黑榜、个人备注与必点菜（`_openid` + `poiId` 唯一） | 仅创建者可读，不可直写 |
| `imports` | 链接/文本/图片导入记录与提取摘要 | 仅创建者可读，不可直写 |
| `recommendation_events` | 推荐反馈（「今天不想吃」屏蔽与「拍板」记录） | 仅创建者可读，不可直写 |
| `places` | 公共 POI 缓存（含双源融合字段与 14 天 TTL AI 公共特征，确定性 ID = `sha256(poiId)`） | 所有人可读，不可直写 |
| `place_search_cache` | 搜索与逆地理编码缓存 | 客户端不可读写 |
| `amap_route_rate_limits` | 路线限流时间槽 | 客户端不可读写 |
| `service_quotas` | 每日 AI 调用配额计数与预算熔断 | 客户端不可读写 |

所有写入均通过云函数完成；数据库规则由 `cloudbase/database.rules.json` 统一定义。

## 快速开始

### 前置要求

- [微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)
- 一个已开通云开发的微信小程序 AppID
- 高德开放平台 Web 服务 Key（及可选腾讯位置服务 Key、OpenAI-compatible AI 服务 Key）
- Node.js（本地跑测试与构建用）

### 安装与配置

1. 安装根目录依赖：

   ```bash
   npm install
   ```

2. 用微信开发者工具导入项目根目录的 `project.config.json`。

3. 开通云开发并创建环境，把环境 ID 填入 `miniprogram/app.ts` 的 `cloudEnvironment`。

4. 为云函数配置环境变量（云开发控制台 → 云函数 → 配置）：
   - `AMAP_WEB_KEY`：高德 Web 服务 Key（`place-search`、`place-routes`、`link-import`、`recommend`、`ai-import`）
   - `AMAP_ROUTE_QPS`：骑行逐条路线 API 限流值（`place-routes`、`recommend`），不高于 Key 实际配额，示例 `3`
   - `QQMAP_WEB_KEY`（可选）：腾讯位置服务 Key（`place-search`、`place-enrich` 逆地理/双源融合）
   - `AI_API_BASE`、`AI_API_KEY`、`AI_VISION_MODEL`、`AI_TEXT_MODEL`、`AI_DAILY_BUDGET_LIMIT`（可选）：OpenAI-compatible 服务地址、密钥、视觉/文本模型与日熔断上限（`ai-import`、`place-enrich`；未配置时自动降级，不影响基础功能）

### 部署数据库规则

规则下发使用 `@cloudbase/manager-node` 管理端凭证（脚本会先创建缺失集合再下发规则，可重复执行）：

```bash
TCB_ENV_ID=<环境ID> TENCENTCLOUD_SECRETID=<id> TENCENTCLOUD_SECRETKEY=<key> npm run rules:deploy
```

### 部署云函数

在微信开发者工具中，对 `cloudfunctions/` 下每个函数目录右键选择「上传并部署：云端安装依赖（不包含 node_modules）」。

### 创建数据库索引

在云开发控制台为以下字段创建索引（详见 `todo.md` 第 12 节）：

- `favorites`：`_openid` + `poiId` 复合唯一索引
- `imports`、`recommendation_events`、`users`：`_openid`
- `places`：`poiId`

## 本地开发与测试

```bash
npm test                                      # 运行全部 Vitest 测试
npm run test:watch                            # 监听模式
npm run typecheck                             # TypeScript 类型检查
npm run build --prefix cloudfunctions/<name>  # 构建单个云函数（tsc 产出 index.js）
```

测试覆盖：云函数逻辑与权限隔离（`tests/cloudfunctions/`）、页面与控制器契约（`tests/miniprogram/`）、数据库规则与部署脚本（`tests/cloudbase/`）。

## 安全与隐私设计

- **身份可信**：用户身份一律取自云函数运行时的微信调用上下文（`WX_CONTEXT_KEYS`），客户端传入的任何 OpenID/owner 参数均被忽略或拒绝。
- **数据隔离**：个人集合仅创建者可读且客户端不可直写；跨账号无任何可复现的越权路径。
- **密钥不出云端**：高德 Key 仅存于云函数环境变量；客户端不直连高德，只调用云函数。
- **链接解析防护**：仅允许 HTTPS 白名单域名，限制重定向次数、响应大小与超时，防 SSRF。
- **最小化分享**：分享路径仅 `v=1` + `poiId`，从公共 POI 重查详情，不含身份、备注或清单。
- **位置用途受限**：位置仅用于当次附近查询与路线计算，不保存轨迹。
- **数据展示诚实**：评分/人均/营业状态缺失时隐藏字段并重新归一化推荐权重；缓存数据标注更新时间，不冒充实时结果。

## 已知部署注意事项

- 云函数运行时为 Node.js 16（无全局 `fetch`），HTTPS 调用统一走 `cloudfunctions/shared/https-json.ts`。
- SCF 运行时可能给入口函数传入第三参 callback，覆盖 SDK 默认参数并导致 `sdk.init is not a function`；`cloudfunctions/shared/cloudbase-sdk.ts` 对参数做形状校验并回落到 `require('@cloudbase/node-sdk')`。
- `@cloudbase/node-sdk` 必须使用 3.x（4.x 是浏览器 js-sdk 包装，与 server API 不兼容），共享模块会在加载时显式报错。

## 相关文档

- [设计规格](docs/superpowers/specs/2026-08-17-nearby-food-mini-program-design.md) — 产品目标、推荐规则、架构与验收标准
- [实施计划](docs/superpowers/plans/2026-08-17-nearby-food-mini-program.md)
- [发布验收清单](docs/release-checklist.md) — 发布门禁，含生产环境实测项
- [部署与发布任务清单](todo.md) — 当前迭代的逐步操作清单
- [隐私数据台账](docs/privacy-data-inventory.json)
