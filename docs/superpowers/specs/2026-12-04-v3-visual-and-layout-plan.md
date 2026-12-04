# 「最想吃啥」V3 视觉体系与页面布局重构规划

日期：2026-12-04  
分支：`feat/v3`（基于 `main@6ca9dae`）  
状态：V3-M1 至 V3-M3 已全部实施完成（待终验合入）

---

## 1. V3 核心目标

在 V2 跑通数据底座（双 LBS 融合、AI 截图/文案导入、8 大场景「帮你挑」、个人红黑榜与首页秒开缓存）之后，V3 聚焦**视觉识别度提升、页面空间减负与交互顺手度打磨**：

1. **双主题视觉体系（暖纸杂志 ↔ 多巴胺贴纸一键实时切换）**
   - **默认主题 `editorial`（「暖纸杂志 · Editorial Bistro」）**：暖亚麻纸底 `#F7F4EE` + 象牙白卡片 `#FFFFFF` + `1px` 暖灰细线 `#E6DFD3` + 日落柿红杏暖渐变主卡 `#D95D39 → #F29559` + 鼠尾草绿 `#3F624D` 点缀，兼具杂志排印质感与明快食欲感。
   - **趣味主题 `popzine`（「多巴胺贴纸 · Pop Zine」）**：奶油黄纸底 `#FFF8E2` + `4rpx` 实线墨黑描边 `#1E1916` + 实体硬投影 `6rpx 6rpx 0 #1E1916` + 芥末黄大卡 `#FFD23F` + 番茄橙红 `#FF5A36` + 薄荷青 `#4ECDC4` + 物理按压下沉动效，放大「替我拍板」「红黑榜」「盲盒」决策乐趣。
2. **全站 6 页面布局与底部导航减负**
   - **底部自定义导航（`custom-tab-bar`）**：取消中央凸起大球造成的约 `174rpx` 纵向占位，改为轻薄悬浮胶囊栏（约 `100rpx + 安全区`），全站 Tab 页底部留白由 `240rpx` 收敛为 `188rpx`。
   - **「我的」页（`pages/settings`）**：升级为非对称 Bento 美食资产卡（补齐避雷屏蔽数）+ 双主题可视化预览切换卡 + 低干扰底部危险操作区。
   - **首页「想吃」（`pages/home`）**：精简顶部冗余层，把占整行的半径条收敛为单行「范围胶囊 + 带数量角标的状态筛选」，首屏释放约 `180rpx` 让最近想吃进入黄金视野；地图模式扩高至 `65vh` 并配浮动信息卡。
   - **「帮你挑」（`pages/recommend`）**：TOP 1 卡片去重进度条，改用一行紧凑指标徽章，首屏可同时完整展示 TOP 1 与第 2 家；「替我拍板」升级为弹出式浮层抽签卡。
   - **详情页（`pages/place-detail`）**：中段 3 个通栏大按钮改为**底部吸底操作栏**（释放约 `330rpx` 让「我的美食笔记」顺滑上移），无图门店增加风格化封面，联系电话支持点击直拨。
   - **搜店页 & 导入页（`pages/place-search` / `pages/import` / `branch-picker`）**：搜店改为顶部一体化单行栏（首屏从 `~560rpx` 缩至 `~110rpx`），导入页城市收进右上角轻胶囊，勾选分店统一改为**底部吸底确认栏**，`branch-picker` 格式化展示 `350m / 2.4km`。

---

## 2. 三个实施里程碑

### V3-M1：双主题 Token 引擎、悬浮底栏减负与「我的」页重构
- `miniprogram/app.wxss` & `app.json`：建立完整的语义化 CSS 变量表（`.theme-editorial` / `.theme-popzine`）及按压回弹物理动效。
- `miniprogram/services/theme.ts`：主题持久化（`wx.setStorageSync`）、导航栏颜色联动（`wx.setNavigationBarColor`）与页面/底栏实时同步方法 `syncPageTheme`；账号注销时同步清理本地主题偏好。
- `miniprogram/custom-tab-bar/*`：支持双主题样式隔离适配，瘦身为轻薄悬浮胶囊。
- `miniprogram/pages/settings/*`：Bento 资产网格 + 所见即所得双主题切换卡 + 低干扰注销入口。
- `home / recommend / place-detail / place-search / import` 全部接入 `theme-{{theme}}` 与 `onShow` 实时同步。

### V3-M2：高频 Tab 页布局重构（首页 + 帮你挑）
- 重构 `miniprogram/pages/home/*`：紧凑顶栏 + 单行「范围弹窗/循环胶囊 + 计数筛选」+ 沉浸式地图视图。
- 重构 `miniprogram/pages/recommend/*`：紧凑 TOP 1 卡片（取消两条冗长进度条，首屏露第 2 家）+ 抽签浮层卡。

### V3-M3：功能辅助页布局重构（详情 / 搜店 / 导入 / 分店选择器）与 V3 终验
- 重构 `miniprogram/pages/place-detail/*`：吸底导航/收藏/分享栏 + 一键拨号 + 无图封面占位。
- 重构 `miniprogram/pages/place-search/*` & `components/branch-picker/*`：单行一体化搜索条 + 吸底批量加入栏 + 距离格式化。
- 重构 `miniprogram/pages/import/*`：城市胶囊折叠 + 吸底批量加入栏。
- 同步 `docs/review-feature-list.md`、`README.md` 与全量发布门禁验证。
