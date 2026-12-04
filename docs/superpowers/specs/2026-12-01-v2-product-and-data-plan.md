# 「最想吃啥」V2 产品与数据架构规划

日期：2026-12-01  
分支：`feat/v2`（基于 `main@5398d8d`）  
状态：M1–M4 已实施完成（待终验合入）

---

## 1. 背景与 V1 核心痛点诊断

V1（`v0.1.0`）已完成核心基础设施建设（微信 OpenID 隔离、7 个 CloudBase 云函数、高德搜索与限流路线、链接安全导入、单店最小化分享、事务锁账号注销、Vitest 单元测试与规则部署）。但在真实使用场景下，V1 存在四个阻碍留存与复用的核心问题：

1. **录入成本偏高，冷启动摩擦大**
   - `miniprogram/pages/place-search/index.ts` 要求用户同时手填「餐厅名称」与「城市」，未基于当前定位自动填充城市。
   - `link-import` 受限于美团/大众点评防爬与登录墙，依赖用户复制含【店名】的完整分享文案并切回粘贴；用户在小红书、抖音、微信聊天截图种草后没有直达通道。
2. **收藏夹内容干瘪且缺少管理闭环**
   - `miniprogram/services/cloud.ts` 仅封装了 `listFavorites` 与 `addFavoriteBatch`，客户端尚未接入删除收藏（`remove`）及编辑更新能力。
   - 首页列表仅展示「店名 + 地址 + 距离」，缺少想吃/吃过状态、红黑榜评价、个人备注、必点菜与适合场景，难以沉淀个人美食资产。
3. **「帮你挑」偏重表单筛选，缺乏决策爽感**
   - 预算区间、最长路程、半径、出行方式全量前置，心智接近简化版地图搜索；用户打开时想要的是「当下 10 秒替我拍板」，而非再填一遍筛选条件。
4. **高德单一 LBS 数据源完整度有限**
   - 高德 `/v5/place/around` 偏重地理导航属性，餐饮 POI 常缺失评分、人均、营业时间、清晰菜品图与特色口碑标签，导致推荐卡片与详情页吸引力不足。

---

## 2. V2 产品定位与核心原则

### 2.1 产品定位

从 V1 的「**静态地图收藏夹**」升级为「**私人美食种草库 + 10 秒帮你拍板工具**」：
- **更好存**：随手截一张小红书/抖音/点评/聊天图或粘贴一段话，AI 自动提取店名、推荐菜、种草理由与标签，自动识别所在城市并匹配真实地图 POI。
- **更好看、更好管**：列表 / 地图双视图看「我想吃 / 红榜 / 避雷」，每家店兼具公开多源信息与仅自己可见的私密笔记、必点菜。
- **更好选**：按当下时间与用餐场景一键推荐 3 家精选，联动个人红黑榜（避雷过滤/降权、附近想吃加权），支持「换一批」「划掉今天不吃」「转盘拍板」。

### 2.2 个人主体合规红线

为确保个人主体微信小程序可顺利过审且不触碰高风险资质要求，V2 严格遵守以下边界：

1. **不做开放式 AI 聊天/对话机器人**：避免触发个人主体无法办理的深度合成/生成式 AI 算法备案问题；大模型仅作为云端**非对话式结构化提取工具**（解析截图/文案中的餐厅字段）与**公共门店标签整理工具**。
2. **个人资产严格私有，不做公开 UGC 社区**：用户笔记、打卡状态、红黑榜评价、种草标签及上传截图仅当前微信账号可见，不开放公开评论、关注、排行榜或公开清单流，避免触发社交/点评类目资质要求。
3. **单店分享继续最小化脱敏**：`share-place` 与分享卡片路径严格只携带 `v=1` 与 `poiId`，仅从公共 `places` 集合投影公开基础信息与公共 AI 特征摘要，绝不携带分享者的个人笔记、红黑榜、备注或 OpenID。
4. **不碰非公开抓取**：继续禁止读取美团/大众点评个人账号收藏、保存第三方 Cookie 或抓取非公开榜单。
5. **隐私与注销同步更新**：新增图片导入（若涉及云存储临时或个人图片）、AI 文本解析、个人备注/反馈字段时，同步更新小程序后台《用户隐私保护指引》、`docs/privacy-data-inventory.json` 及 `delete-account` 清理范围。

### 2.3 低成本运行边界

1. **公共数据强缓存跨用户复用**：双 LBS 融合字段与公共门店 AI 富化结果写回公共 `places` 集合，设置 `14–30` 天 TTL；同一门店只富化一次，全用户共享缓存。
2. **按需懒触发，不批量扫库**：仅在用户打开门店详情、加入收藏或推荐进入最终展示 Top K 时才按需触发双源融合与 AI 富化，绝不对搜索返回的 25–100 家候选全部调用。
3. **全局日配额熔断**：新增内部集合 `service_quotas` 记录每日 AI / 外部付费 API 调用次数与预算上限，触达阈值后自动降级为纯 LBS 基础展示，保障个人开发者成本可控。
4. **轻量化模型与客户端压缩**：截图导入在小程序端先通过 `wx.compressImage` / Canvas 缩放至合理分辨率（如长边 ≤ 1280px）后再上传云端识别；文本提取与摘要优先选用高性价比轻量模型。

### 2.4 继承 V1 核心工程不变量

- **可信身份**：所有云函数一律通过 `cloudfunctions/shared/cloudbase-sdk.ts` 的 `wxContextFromEnv()` 提取 `OPENID`，忽略或拒绝客户端传入的任意身份字段。
- **写入收敛与规则隔离**：继续保持 `cloudbase/database.rules.json` 禁止所有客户端直写，个人集合仅创建者可读，缓存与限流/配额集合客户端完全不可读写。
- **Node 16 运行时兼容**：云函数所有出站 HTTPS 请求走 `cloudfunctions/shared/https-json.ts`；入口函数保持 `main(event, context, injected)` 并经 `selectCloudBaseSdk` 校验 `@cloudbase/node-sdk` 3.x 形状。
- **确定性文档 ID 与注销事务锁**：沿用 `sha256(poiId)` 与 `sha256(openid\0poiId)` 确定性 ID；所有个人数据写入前经 `ensureAccountWritable` 检查 `users` 文档事务锁状态；`delete-account` 保持事务锁 + 分页清理，且绝不误删 `places` 或他人数据。

---

## 3. 四阶段里程碑规划（每阶段可独立验收）

### M1：基础体验补齐 + 双 LBS 融合底座

**目标**：消除 V1 明显的操作卡点，打通收藏完整 CRUD，并建立「高德 + 腾讯位置服务」双源融合管道。

1. **自动逆地理编码填充城市**
   - 获取定位或手选地点后，通过云端逆地理编码自动解析当前城市与商圈，预填 `place-search` 的城市输入框（用户仍可手动修改），不再强制空白手填。
   - 顺手清理技术债：统一 `cloudfunctions/place-search/index.ts` 使用 `sdk.SYMBOL_CURRENT_ENV`（与其余 6 个云函数一致）；统一 `README.md` 与 `miniprogram/pages/home/index.ts` 的默认半径口径。
2. **收藏全生命周期闭环（删除 + 个人美食笔记）**
   - 扩展 `cloudfunctions/favorites`（`index.ts`、`repository.ts`）及 `miniprogram/services/cloud.ts`：
     - 接入 `removeFavorite(poiId)`。
     - 新增 `updateFavorite`（更新 `status: 'want' | 'visited'`、`verdict?: 'love' | 'ok' | 'avoid'`、`note?: string`、`recommendedDishes?: string[]`、`sceneTags?: string[]`、`visitedAt?: string`）。
     - 事务内同样执行 `ensureAccountWritable`，保持注销锁定期间拒绝写入。
3. **首页升级（列表 / 地图双视图 + 状态筛选）**
   - 新增「想吃 / 吃过（红榜 / 一般 / 避雷）」状态筛选胶囊，以及列表视图 ↔ 微信原生 `<map>` 地图视图切换。
   - 地图模式用不同样式 Marker 区分「想去（高亮）」与「红榜/避雷」，点击气泡可直达详情或发起导航。
4. **双 LBS 融合（高德 + 腾讯位置服务）**
   - 引入腾讯位置服务 WebServiceAPI（环境变量 `QQMAP_WEB_KEY`，仅存云端）。
   - 保持高德 `poiId` 作为系统唯一主标识，在写入/更新公共 `places` 时，按坐标近邻（≤ 150 米）+ 标准化店名相似度与腾讯 POI 进行对齐融合。
   - 补全并标准化 `openingHours`（营业时间）、`phone`（电话，脱敏或按需展示）、`photos`（多图补充）、`businessArea`、`categories`、`rating`、`averageCost`、`tencentPoiId`、`fusedAt`。
   - 腾讯配额不足或超时时静默降级回纯高德数据，不阻塞主流程。

**M1 验收标准**：
- 进入搜索页无需手填城市即可搜索；首页支持删除收藏、标记红黑榜、切换地图模式查看附近想吃分布。
- 融合后的公共 `places` 能补齐高德缺失的营业时间/图片/商圈等字段，且无腾讯 Key 泄漏到客户端。

---

### M2：AI 种草导入 + 个人美食资产

**目标**：把种草录入耗时压缩到「截图/粘贴 → 3 秒确认收藏」，让用户的每条收藏都有「为什么想吃」和「点什么菜」。

1. **多模态 AI 截图 / 文案一键导入**
   - 客户端新增「截图 / 图文识别导入」入口（支持从相册选择小红书、抖音、大众点评、微信聊天截图，压缩后上传至 CloudBase 临时路径，或直接粘贴任意种草长文）。
   - 新增独立云函数 `ai-import`：
     - 检查 `service_quotas` 日配额与输入大小限制；
     - 调用云端配置的大模型接口（OpenAI-compatible HTTPS JSON 请求，经 `https-json.ts` 适配 Node 16），通过严格 JSON Schema 约束输出餐厅列表，每条包含：`name`、`branchHint`、`cityHint`、`recommendedDishes[]`、`reasonSummary`、`estimatedCost`、`sceneTags[]`；
     - 解析完成后立即删除云端临时截图文件（无论成功或失败均在 `finally` 清理）；
     - 批量结合用户当前位置匹配高德 POI（利用既有 `place-search` + `places` 落库），返回可勾选的候选列表。
   - 确认收藏时，将 AI 提取的「推荐菜 + 种草理由 + 场景标签」自动预填进该用户的 `favorites` 个人字段（用户可在保存前微调）。
2. **详情页与「我的」页升级**
   - `place-detail` 清晰分区：上半区展示「公开门店信息」（多图轮播、营业时间、评分、人均、品类、地址、商圈），下半区展示「我的美食笔记」（想吃/吃过状态、红榜/一般/避雷切换、必点菜标签、私密备注、编辑与移除收藏）。
   - 从好友分享打开他人分享的餐厅时，不展示任何个人笔记区，仅显示「加入我的想吃」。
   - 「我的」页增加个人美食资产概览（想吃总数、已打卡、红榜数、避雷数），强化账号价值感与留存动力。

**M2 验收标准**：
- 单张包含 1–5 家餐厅的种草截图或长文本可识别出结构化餐厅与推荐菜，匹配 POI 后可一键批量入库并带入个人笔记。
- 临时截图在解析后即时清理；未配置 AI Key 或超日配额时返回可理解降级提示，并可一键回退到关键词搜索或常规链接导入。

---

### M3：公共门店 AI 富化缓存 + 「10 秒帮你拍板」场景化推荐

**目标**：让「帮你挑」从填表筛选器变成真正的智能决策助手，兼顾透明可信与低成本。

1. **公共门店 AI 富化缓存（`place-enrich`）**
   - 新增独立云函数 `place-enrich`（或作为内部公共能力由详情/推荐按需调用），对尚未富化或超过 `14–30` 天 TTL 的公共 `places` 补充结构化特征：
     - `enrichment.signatureDishes`（招牌菜列表）
     - `enrichment.flavorTags`（口味/菜系特征，如「偏辣」「清淡」「锅气足」）
     - `enrichment.sceneTags`（适合场景，如「一人食」「快吃」「夜宵」「约会」「聚餐」）
     - `enrichment.oneLiner`（一句话客观特点摘要，禁止主观营销夸大）
     - `enrichment.enrichedAt` 与来源说明
   - 约束：仅基于门店已有的合规公开字段与联网公开检索摘要整理；缺乏依据的字段留空，严禁模型幻觉编造具体菜价或虚假评分。
   - 受 `service_quotas` 每日上限控制，单次推荐仅对最终排名前列的少数门店按需补充。
2. **场景化「帮你挑」重构**
   - **默认场景胶囊**（按当前本地时段智能高亮推荐默认项）：
     - 工作日午间：`工作餐快吃`、`一个人也自在`
     - 晚间：`下班犒劳`、`约会氛围`、`朋友小聚`
     - 深夜（≥ 21:00）：`夜宵续命`
     - 通用兜底：`盲盒随便吃`、`从我想吃清单里挑`
   - **高级筛选折叠**：预算上下限、最长路程、半径、出行方式继续保留在折叠抽屉内，不占用首屏决策心智。
   - **联动个人收藏与红黑榜的透明打分**：
     - 在 `src/domain/recommendation.ts` 保持既有 5 维权重可解释框架的基础上，为「个人化推荐请求」扩展合法信号：
       - 用户标记为 `verdict === 'avoid'`（避雷）的门店默认过滤（或提供开关显式降权并标明）；
       - 用户个人 `favorites` 中同区域 `status === 'want'`（未去过且想吃）或符合偏爱场景的门店给予适度加权，并在 `reasons` 中明确写出如「来自你的想吃清单」「符合个人偏爱场景」（严格遵守「仅引用真实参与打分的信号」原则）。
   - **10 秒决策互动**：
     - 首屏聚焦展示 **3 家精选推荐大卡**（突出店名、距离/路程 chip、招牌菜标签、一句话亮点、推荐理由）。
     - 每张卡片支持「划掉（今天不吃）」——写入 `recommendation_events`（受 OpenID 隔离并在注销时删除），立即顺位补入下一家候选；
     - 底部提供「换一批」与「🎲 替我拍板」轻量转盘/随机抽取动效，帮助选择困难用户快速锁定 1 家并直接发起导航。

**M3 验收标准**：
- 打开「帮你挑」无需手动填任何表单即可在 10 秒内拿到 3 家带招牌菜/场景说明的精选餐厅，支持划掉重补与转盘拍板。
- 个人避雷店不会再被盲目推到 Top 3；`recommendation_events` 严格按 OpenID 隔离且在账号注销时被完整清除。

---

### M4：体验打磨与 V3 预留

1. **性能与启动体感优化**
   - 首页增加本地 Storage 轻量缓存（仅存最近一次非敏感展示快照与时间戳，登录态变化或注销时立即清除），打开秒出列表并在后台静默拉取最新距离排序。
   - 完善空状态引导文案、加载骨架屏与转盘/翻牌微交互。
2. **V3 扩展预留（本阶段不实施，仅在架构上保持兼容）**
   - 饭搭子「一起选」私密房间（基于共享候选池与双向划掉/点赞收敛，需设计临时房间集合及过期清理策略）。
   - 专题想吃清单的按需脱敏分享。

---

## 4. 数据模型、云函数与环境变量变更清单

### 4.1 数据库集合扩展设计（`cloudbase/database.rules.json`）

| 集合 | 变更类型 | 关键字段与规则说明 |
| --- | --- | --- |
| `places` | 扩展字段 | 主文档 `_id = sha256(poiId)`。新增 `openingHours`、`phone`、`tencentPoiId`、`fusedAt`、`enrichment`（`signatureDishes`、`flavorTags`、`sceneTags`、`oneLiner`、`enrichedAt`）。规则保持 `read: true, write: false`。 |
| `favorites` | 扩展字段 | 主文档 `_id = sha256(openid\0poiId)`。新增 `status`（`'want' \| 'visited'`，默认 `'want'`）、`verdict`（`'love' \| 'ok' \| 'avoid'`）、`note`、`recommendedDishes`、`sceneTags`、`updatedAt`、`visitedAt`。规则保持 `read: "doc._openid == auth.openid", write: false`。 |
| `imports` | 扩展字段 | 记录导入类型（`link` / `text` / `image`）、提取候选摘要与状态；不含已删除临时图片的持久引用。规则不变。 |
| `recommendation_events` | 启用写入 | 记录个人「今天不吃 / 划掉」「拍板采纳」事件（`poiId`、`action`、`scene`、`createdAt`、`expiresAt`），仅用于个人推荐过滤/调优。规则保持仅本人可读。 |
| `service_quotas` | 新增集合 | 按日期分片记录 AI 与外部服务调用配额消耗，防成本失控。规则：`read: false, write: false`（仅云函数管理端可读写）。 |

### 4.2 云函数变更与新增清单

| 函数 | 状态 | 职责说明 |
| --- | --- | --- |
| `favorites` | 修改 | 补齐 `update`（状态/红黑榜/备注/推荐菜/场景标签），继续事务锁保护与 OpenID 校验 |
| `place-search` | 修改 | 新增逆地理编码（获取当前城市与商圈）、可选双 LBS 融合逻辑与 `SYMBOL_CURRENT_ENV` 统一 |
| `recommend` | 修改 | 支持场景预设参数、联动本人 `favorites`（想吃加权/避雷过滤）与 `recommendation_events`（划掉屏蔽）、返回 `enrichment` 展示字段 |
| `share-place` | 修改 | 公共字段白名单投影新增 `openingHours`、`enrichment` 公开摘要（严禁投影任何个人笔记字段） |
| `delete-account` | 修改 | 若产生个人云存储文件，同步分页清理云存储文件后再删文档；保证 `favorites` / `imports` / `recommendation_events` / `users` 全量清除 |
| `ai-import` | 新增 | 截图/文本多模态结构化提取、配额检查、临时文件清理、POI 对齐匹配 |
| `place-enrich` | 新增 | 按需执行「双 LBS 融合 + AI 公共特征富化」并带 TTL 写回 `places`，内置每日配额熔断 |

### 4.3 新增云端环境变量（严禁写入源码与客户端包）

| 变量名 | 用途 | 所属云函数 |
| --- | --- | --- |
| `QQMAP_WEB_KEY` | 腾讯位置服务 WebServiceAPI Key（逆地理编码、POI 融合补全） | `place-search`、`place-enrich` |
| `AI_API_BASE` | OpenAI-compatible 接口基础地址 | `ai-import`、`place-enrich` |
| `AI_API_KEY` | 大模型服务密钥 | `ai-import`、`place-enrich` |
| `AI_VISION_MODEL` | 截图多模态识别模型名 | `ai-import` |
| `AI_TEXT_MODEL` | 文本解析与门店摘要模型名 | `ai-import`、`place-enrich` |
| `AI_DAILY_BUDGET_LIMIT` | 每日全局 AI 调用次数/预算熔断上限 | `ai-import`、`place-enrich` |

---

## 5. 测试、安全与发布门禁

每次里程碑合入前均须满足以下门禁要求：

1. **自动化测试**：`npm test` 与 `npm run typecheck` 全量通过；新增/修改的云函数与前端控制器均补齐 Vitest 单元测试（特别是 `tests/cloudfunctions/privacy.test.ts` 对个人笔记隔离、分享脱敏与账号注销的守卫测试）。
2. **规则与构建检查**：`cloudbase/database.rules.json` 经规则测试校验；所有变更云函数执行 `npm run build --prefix cloudfunctions/<name>` 并校验 `dist/` 产物可运行。
3. **双账号与真机回归**：
   - 验证账号 A 的红黑榜、备注、划掉记录对账号 B 完全不可见，分享卡片不泄漏任何个人笔记；
   - 验证「断网 / 无 AI Key / 日配额耗尽」时，搜索、推荐、详情均平稳降级回基础 LBS 数据；
   - 提交审核前执行 `git diff --check`、密钥扫描与 `node_modules` 忽略检查，并同步更新 `docs/review-feature-list.md` 与后台《用户隐私保护指引》。
