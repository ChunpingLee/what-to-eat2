# 最想吃啥（微信小程序）

一款「私人美食种草库 + 10 秒帮你拍板」微信小程序。用户可通过分享链接/清单文案纯正则批量解析、基础通用印刷体 OCR 取字或站内搜索建立个人想吃清单，记录仅自己可见的红黑榜、必点菜与私密笔记；首页提供列表/地图双视图与本地快照秒开；「帮你挑」提供 8 大日常决策场景、高频快捷筛选胶囊与底部抽屉、巨型 3D 餐厅魔方拍板及透明推荐理由。

门店公共数据基于高德 Web 服务 API V5（含 `/v5/place/detail`、招牌菜标签与室内楼层）与可选腾讯位置服务融合，前端全程零大模型与零深度合成能力（个人主体合规）。不读取美团/大众点评账号收藏，不抓取任何非公开榜单，不做公开 UGC 社区。

## 界面预览

<table>
  <tr>
    <td align="center" width="25%">
      <img src="docs/screenshots/home-list.jpg" width="200" alt="想吃首页列表视图" /><br />
      <sub><b>想吃首页 · 列表视图</b><br />Hero「今晚就吃它」与缩略图清单</sub>
    </td>
    <td align="center" width="25%">
      <img src="docs/screenshots/home-map.jpg" width="200" alt="想吃首页地图视图" /><br />
      <sub><b>想吃首页 · 地图视图</b><br />地图标点定位与底部预览浮卡</sub>
    </td>
    <td align="center" width="25%">
      <img src="docs/screenshots/recommend-list.jpg" width="200" alt="帮你挑附近推荐" /><br />
      <sub><b>帮你挑 · 附近推荐</b><br />场景胶囊、Top1 匹配度与特色摘要</sub>
    </td>
    <td align="center" width="25%">
      <img src="docs/screenshots/recommend-pick.jpg" width="200" alt="帮你挑替我拍板" /><br />
      <sub><b>帮你挑 · 替我拍板</b><br />10 秒抽签弹窗与一键出发导航</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <img src="docs/screenshots/place-detail.jpg" width="200" alt="餐厅详情与门店亮点" /><br />
      <sub><b>餐厅详情与亮点</b><br />多图轮播、营业事实与推荐菜标签</sub>
    </td>
    <td align="center" width="25%">
      <img src="docs/screenshots/import-screenshot.png" width="200" alt="文案链接与图片取字导入" /><br />
      <sub><b>文案链接 &amp; 图片取字导入</b><br />纯规则清单解析与基础 OCR 选行搜店</sub>
    </td>
    <td align="center" width="25%">
      <img src="docs/screenshots/settings-editorial.jpg" width="200" alt="暖纸杂志主题" /><br />
      <sub><b>我的 · 暖纸杂志</b><br />暖亚麻纸感与柿红暖光风格</sub>
    </td>
    <td align="center" width="25%">
      <img src="docs/screenshots/settings-dopamine.jpg" width="200" alt="多巴胺贴纸主题" /><br />
      <sub><b>我的 · 多巴胺贴纸</b><br />奶油底色、墨黑硬边潮玩风格</sub>
    </td>
  </tr>
</table>

## 功能说明

### 1. 想吃首页（列表 / 地图双视图）
- **距离优先与 Hero 卡片**：所有收藏门店按当前位置距离升序排列，最近一家突出显示为「今晚就吃它」大卡，直接附带必点菜预览、个人备注、门店缩略图与「出发去吃」导航入口。
- **双视图与多维筛选**：支持「列表 / 地图」即时切换（地图点击标点弹出门店浮卡），顶部胶囊可按范围（`全部 / 1 / 3 / 5 / 10 公里`）与状态（`全部 / 想去吃 / 红榜 / 避雷`）筛选。
- **冷启动秒开与兜底**：本地仅缓存非敏感展示快照，实现打开首页先渲染、后台静默更新最新距离；图片统一规范为 HTTPS 并在加载失败时自动回退为品类 Emoji；若定位被拒可随时「手动选择地点」。

### 2. 帮你挑（场景化推荐 + 3D 魔方拍板）
- **8 大日常决策场景**：内置「午饭快吃、一个人吃、下班犒劳、朋友聚餐、约会氛围、深夜觅食、想吃里挑、随机盲盒」，进入即结合本地时段给出快捷切换。
- **高频快捷胶囊 + 半屏筛选抽屉**：常用范围、出行方式（步行 / 骑行 / 驾车）与预算档位放于顶部一键循环切换，品类与关键词等精细筛选收纳在底部半屏抽屉中，改动即时生效。
- **稳定分页与后台预加载**：每次翻页稳定补足 10 条（通过 `excludePoiIds` 与路由补轮填充避免半页或重复），并在渲染后后台静默预取下一批，上滑无需漫长等待。
- **透明推荐与全卡片进详情**：展示综合匹配度分值、步行/驾车估算时间与可解释推荐理由；自动过滤本人标记「避雷」的门店并适度加权「红榜 / 想吃清单」；点击 TOP 1 或任意列表卡片直达门店详情（卡内「加入想吃 / 导航 / 不想吃」按钮防冒泡不误触）。
- **3D 魔方 10 秒拍板**：提供「🎲 替我拍板」3D 魔方抽签（由随机选出的 6 家真实候选门店贴面旋转并放大揭晓 Home 风 Hero 结果卡）、「↻ 换一批」轮换与「不想吃」临时屏蔽。

### 3. 文案批量导入、图片取字（OCR）与全城搜店
- **二合一纯确定性「导入想吃」（零大模型）**：
  - **文案 / 链接（默认）**：支持「📋 读取剪贴板」一键粘贴，兼容美团、大众点评、高德地图分享链接（仅访问 HTTPS 白名单域名，防 SSRF），并用纯正则规则支持多行编号清单、多个 `【店名】`/`「店名」`、纯店名与 `必点：菜1 菜2` 批量拆分解析。
  - **图片取字 (OCR)**：基于腾讯云通用印刷体识别（`GeneralBasicOCR`）提取图片文字行（自动过滤手机状态栏/App 底部栏噪音，且在云端 `finally` 块立即删除临时图片），由用户手动点选包含店名的文字行（最多 5 行）一键匹配门店或转入文案框编辑。
- **自动城市与多分店批量收藏**：逆地理编码自动填充当前城市（支持手动切换城市或全城检索），搜索页与导入页共用分店选择器，同名多分店一次勾选入库，并可同步将解析出的必点菜写入私人笔记。

### 4. 餐厅详情、私人笔记与脱敏分享
- **高德 V5 丰富公开门店档案**：
  - **增强相册轮播**：支持多图轮播（含 `1 / N` 页码、高德图片说明角标及 `wx.previewImage` 全屏看大图）与无图 Emoji 封面兜底，并按 7 天缓存自动通过 `/v5/place/detail` 补全历史门店字段；
  - **门店核心与楼层**：清晰展示店名、别名、行政区与商圈、`indoor.truefloor` 商场楼层徽章（如 `L3 层`）、综合评分、人均参考、营业状态与去泛词品类标签；
  - **招牌菜与特色亮点**：优先展示高德 `business.tag` 拆分出的真实「招牌菜 / 大家常点」（兼容逗号/顿号/分号多分隔符）及 `keytag`/`rectag` 特色词；
  - **位置与实用信息**：内置紧凑静态门店 `<map>` 预览（点击直接唤起导航）、详细地址一键复制、今日/整周营业时间展开切换，以及单/多电话号码选择拨打。
- **我的美食笔记（仅本人可见）**：在同一页面下方独立分区管理当前门店状态（「想去吃 / 已打卡」）、口碑标签（「红榜 / 一般 / 避雷」）、个人推荐菜与私密备注，未收藏时展示紧凑引导卡片。
- **最小化安全分享**：分享给微信好友时路径仅携带 `v=1` 与 `poiId`，接收方打开后只从公共 `places` 重查公开资料，严禁携带或展示分享者的任何个人笔记与评价。

### 5. 我的美食档案与 V3 双主题
- **个人美食资产看板**：Bento 网格汇总「全部收藏餐厅」「想去吃」「已打卡」「红榜推荐」「已避雷屏蔽」与「已记录必点菜数量」。
- **V3 双主题皮肤**：支持「**暖纸杂志**（暖亚麻纸感 + 柿红暖光）」与「**多巴胺贴纸**（奶油底色 + 墨黑硬边）」即时切换、本地持久化，并搭配瘦身悬浮胶囊 TabBar 与吸底操作栏。
- **隐私边界与账号注销**：页面明确披露数据隔离边界；点击「注销账号并永久删除个人数据」并完成二次确认后，云端通过事务锁 + 分页删除清除本人全部收藏、导入记录、推荐反馈与残留临时文件，同时清空本地缓存与主题偏好。

## 技术栈

- **客户端**：微信原生小程序（TypeScript），地图与定位使用微信内置能力
- **后端**：微信云开发 CloudBase 云函数（Node.js 16 运行时，`@cloudbase/node-sdk` 3.x）
- **数据源与识别**：高德 Web 服务 API（关键字搜索、周边搜索、ID 详情 `/v5/place/detail`、步行/骑行/驾车路线规划）、可选腾讯位置服务与腾讯云通用印刷体 OCR（`GeneralBasicOCR`）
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
docs/                   设计规格、发布验收清单、提审功能清单、隐私数据台账、README 截图（screenshots/）
```

## 云函数

| 函数 | 职责 | 环境变量 | 建议超时 |
| --- | --- | --- | --- |
| `favorites` | 当前用户收藏读取、批量新增（支持个人必点菜预填）、状态与红黑榜更新、删除 | — | 10 秒 |
| `place-search` | 高德关键字/周边搜索、`/v5/place/detail` 按 ID 补全（7 天 TTL）、逆地理编码与可选腾讯 LBS 融合 | `AMAP_WEB_KEY`、`QQMAP_WEB_KEY`（可选） | 15 秒 |
| `place-routes` | 批量路线时间计算（骑行逐条）与步行/驾车距离测量批量接口 | `AMAP_WEB_KEY`、`AMAP_ROUTE_QPS` | 15 秒 |
| `link-import` | 分享链接解析（HTTPS 白名单）、纯规则多行清单/必点菜批量匹配（`parseText`）、腾讯云基础印刷体 OCR（`ocr` + 每日限额与 `finally` 删图） | `AMAP_WEB_KEY`、`OCR_SECRET_ID`、`OCR_SECRET_KEY`、`OCR_REGION`（可选，默认 `ap-guangzhou`）、`OCR_DAILY_BUDGET_LIMIT`（可选，默认 `30`） | 20 秒 |
| `ai-import` | （仓库保留，企业主体可选）截图多模态/文本结构化提取，当前个人主体过审版前端不调用 | `AMAP_WEB_KEY`、`AI_API_*`（个人主体建议留空） | 30 秒 |
| `place-enrich` | （仓库保留，企业主体可选）公共门店批量摘要生成，当前个人主体过审版前端不调用 | `QQMAP_WEB_KEY`、`AI_API_*`（个人主体建议留空） | 20 秒 |
| `recommend` | 8 大场景与筛选候选生成、个人红黑榜/不想吃反馈联动打分及「拍板/屏蔽」事件写入 | `AMAP_WEB_KEY`、`AMAP_ROUTE_QPS` | 20 秒 |
| `share-place` | 按 `poiId` 从公共 `places` 投影公开字段（含招牌菜、楼层、整周营业时间、图注等，严禁返回任何个人笔记） | — | 10 秒 |
| `delete-account` | 账号注销：事务锁 + 分页删除个人数据及残留云存储临时文件 | — | 30 秒 |

## 数据库集合

| 集合 | 用途 | 客户端权限 |
| --- | --- | --- |
| `users` | 用户状态与偏好 | 仅创建者可读，不可直写 |
| `favorites` | 收藏、想吃/吃过状态、红黑榜、个人备注与必点菜（`_openid` + `poiId` 唯一） | 仅创建者可读，不可直写 |
| `imports` | 链接/文案导入记录与提取摘要 | 仅创建者可读，不可直写 |
| `recommendation_events` | 推荐反馈（「今天不想吃」屏蔽与「拍板」记录） | 仅创建者可读，不可直写 |
| `places` | 公共 POI 缓存（含高德 V5 招牌菜/楼层/图注、双源融合字段与可选扩展特征，确定性 ID = `sha256(poiId)`） | 所有人可读，不可直写 |
| `place_search_cache` | 搜索与逆地理编码缓存 | 客户端不可读写 |
| `amap_route_rate_limits` | 路线限流时间槽 | 客户端不可读写 |
| `service_quotas` | 每日 OCR / 可选服务调用配额计数与预算熔断 | 客户端不可读写 |

所有写入均通过云函数完成；数据库规则由 `cloudbase/database.rules.json` 统一定义。

## 快速开始

### 前置要求

- [微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)
- 一个已开通云开发的微信小程序 AppID
- 高德开放平台 Web 服务 Key（及可选腾讯云 OCR 密钥、腾讯位置服务 Key）
- Node.js（本地跑测试与构建用）

### 安装与配置

1. 安装根目录依赖：

   ```bash
   npm install
   ```

2. 用微信开发者工具导入项目根目录的 `project.config.json`。

3. 开通云开发并创建环境，把环境 ID 填入 `miniprogram/app.ts` 的 `cloudEnvironment`。

4. 为云函数配置环境变量（云开发控制台 → 云函数 → 配置）：
   - `AMAP_WEB_KEY`：高德 Web 服务 Key（`place-search`、`place-routes`、`link-import`、`recommend`）
   - `AMAP_ROUTE_QPS`：骑行逐条路线 API 限流值（`place-routes`、`recommend`），不高于 Key 实际配额，示例 `3`
   - `OCR_SECRET_ID`、`OCR_SECRET_KEY`（可选，启用图片取字）：具备 `QcloudOCRFullAccess` 权限的腾讯云 API 密钥（配置在 `link-import`，每月含 1,000 次通用印刷体识别免费额度）；可选配 `OCR_REGION`（默认 `ap-guangzhou`）与 `OCR_DAILY_BUDGET_LIMIT`（默认 `30`）
   - `QQMAP_WEB_KEY`（可选）：腾讯位置服务 Key（`place-search` 逆地理/双源融合）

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
- 微信云开发（SCF）禁止自定义环境变量以 `SCF_`、`QCLOUD_`、`TENCENTCLOUD_` 开头，因此在 `link-import` 中使用 `OCR_SECRET_ID` / `OCR_SECRET_KEY` / `OCR_REGION`。

## 相关文档

- [产品经理视角项目介绍与 AI 产出复盘（Markdown / 交互网页版）](docs/pm-project-overview.md) — 从产品定位、核心取舍到人机协作全周期产出复盘（另附独立展示页 [pm-project-overview.html](docs/pm-project-overview.html)）
- [设计规格](docs/superpowers/specs/2026-08-17-nearby-food-mini-program-design.md) — 产品目标、推荐规则、架构与验收标准
- [实施计划](docs/superpowers/plans/2026-08-17-nearby-food-mini-program.md)
- [提审功能清单](docs/review-feature-list.md) — 微信提审版本描述、测试路径与定位/OCR 说明
- [微信审核整改台账](docs/wechat-review-issues.md) — 驳回记录、合规方案与云端配置说明
- [发布验收清单](docs/release-checklist.md) — 发布门禁，含生产环境实测项
- [部署与发布任务清单](todo.md) — 当前迭代的逐步操作清单
- [隐私数据台账](docs/privacy-data-inventory.json)
