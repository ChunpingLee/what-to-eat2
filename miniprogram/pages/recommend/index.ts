import type { Place } from '../../shared/favorites'
import {
  RECOMMEND_SCENES,
  defaultSceneForHour,
  findRecommendScene,
  type RecommendSceneId,
} from '../../shared/recommend-scenes'
import type { RecommendationRequest } from '../../../src/domain/recommendation'
import type { GeoPoint, TravelMode } from '../../shared/types'
import type { RecommendationItem, RecommendationResult } from '../../../cloudfunctions/recommend/index'
import { FIXED_RESTAURANT_CATEGORIES } from '../../shared/restaurant-categories'
import {
  addFavoriteBatch,
  dismissRecommendation,
  enrichPublicPlaces,
  pickRecommendation,
  recommendPlaces,
} from '../../services/cloud'
import { chooseManualLocation, getCurrentLocation } from '../../services/location'
import { readTheme, syncPageTheme, type ThemeId } from '../../services/theme'
import { buildShareDetailPath } from '../../shared/share'
import { categoryEmoji, formatDistanceLabel, normalizePhotoUrl } from '../home/controller'

type RecommendationStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'locationRequired' | 'error'
type PreferenceMode = 'any' | 'category' | 'keywords' | 'random' | 'scene'

interface SelectOption<T> { label: string; value: T; selected: boolean }

interface SceneOption {
  id: RecommendSceneId
  label: string
  emoji: string
  selected: boolean
  suggested: boolean
}

interface DisplayBars {
  /** 0-100 进度，仅由真实存在的数据推导（与打分口径一致）。 */
  proximity?: number
  proximityLabel?: string
  rating?: number
  ratingLabel?: string
}

export interface DisplayItem extends RecommendationItem, DisplayBars {
  poiId: string
  detailPath: string
  added: boolean
  rankIndex: number
  scorePct: number
  metaText: string
  costText?: string
  walkText?: string
  driveText?: string
  photoUrl?: string
  coverEmoji: string
  oneLiner?: string
  signatureDishes: string[]
  enrichTags: string[]
}

export interface DiceFaceItem {
  poiId: string
  shortName: string
  emoji: string
  photoUrl?: string
  costText?: string
}

interface RecommendationData {
  theme: ThemeId
  status: RecommendationStatus
  preferenceMode: PreferenceMode
  scene?: RecommendSceneId
  sceneOptions: SceneOption[]
  category: string
  keywords: string
  budgetMin: string
  budgetMax: string
  maxMinutes: string
  radiusMeters: number
  travelMode: TravelMode
  categoryOptions: Array<SelectOption<string>>
  radiusOptions: Array<SelectOption<number>>
  travelOptions: Array<SelectOption<TravelMode>>
  items: DisplayItem[]
  pickedItem: DisplayItem | null
  pickModalOpen: boolean
  pickRolling: boolean
  diceFaces: DiceFaceItem[]
  diceTransform: string
  diceLanded: boolean
  rollingPreviewName: string
  rollingPreviewMeta: string
  stale: boolean
  sourceUpdatedAt: string
  errorMessage: string
  savingPoiId: string
  filtersOpen: boolean
  filterSummary: string
  locationSource: 'current' | 'manual'
  radiusQuickLabel: string
  travelQuickLabel: string
  budgetQuickLabel: string
  budgetActive: boolean
  activeFilterCount: number
  drawerCtaText: string
  hasMore: boolean
  loadingMore: boolean
  loadMoreError: string
  /** 结果不足一页且无法再翻页时，建议切换到的更大半径（0 = 无建议）。 */
  widenRadiusMeters: number
}

interface DatasetEvent {
  currentTarget: { dataset: Record<string, unknown> }
}

interface InputEvent { detail: { value?: unknown } }

interface LastRecommendationQuery {
  input: RecommendationInput
  center: GeoPoint
  page: number
}

interface RecommendationPage {
  data: RecommendationData
  /** Non-reactive input store: writing here never re-renders, so iOS same-layer inputs keep their text. */
  values?: { keywords: string; budgetMin: string; budgetMax: string; maxMinutes: string }
  /** Non-reactive: last successful query snapshot, reused when loading more pages on scroll. */
  lastQuery?: LastRecommendationQuery
  /** Non-reactive: last resolved center so rapid filter changes keep manual/resolved location. */
  lastCenter?: GeoPoint
  /** Non-reactive: prevents duplicate loadMore triggers during microtask buffer flush. */
  takingMore?: boolean
  /** Non-reactive: monotonic sequence and timers for 3D dice pick animation. */
  pickRollSeq?: number
  diceRot?: { x: number; y: number }
  pickRollDelayTimer?: ReturnType<typeof setTimeout>
  pickSettleTimer?: ReturnType<typeof setTimeout>
  pickFinishTimer?: ReturnType<typeof setTimeout>
  pickPreviewTimer?: ReturnType<typeof setInterval>
  /** Non-reactive: debounce timer for text/numeric filter inputs. */
  filterDebounceTimer?: ReturnType<typeof setTimeout>
  setData(data: Partial<RecommendationData>): void
  getTabBar?(): { setData(data: { selected?: number; hidden?: boolean; theme?: ThemeId }): void } | undefined
  onLoad(): void
  onShow(): void
  onHide(): void
  onUnload(): void
  onReachBottom(): void
  clearFilterDebounce(): void
  clearPickTimers(): void
  refreshOnFilterChange(): void
  scheduleFilterRefresh(delayMs?: number): void
  onFilterInputCommit(): void
  onScene(event: DatasetEvent): void
  onCategory(event: DatasetEvent): void
  onAnyCategory(): void
  setFiltersOpen(open: boolean): void
  onToggleFilters(): void
  onCloseFilters(): void
  onStopPropagation(): void
  onCycleRadius(): void
  onCycleTravelMode(): void
  onCycleBudgetPreset(): void
  onResetFilters(): void
  refreshFilterSummary(): void
  onKeywordFocus(): void
  onKeywordInput(event: InputEvent): void
  onRandom(): void
  onBudgetMinInput(event: InputEvent): void
  onBudgetMaxInput(event: InputEvent): void
  onMaxMinutesInput(event: InputEvent): void
  onRadius(event: DatasetEvent): void
  onTravelMode(event: DatasetEvent): void
  onRecommend(): void
  onManualLocation(): void
  onWidenRadius(): void
  onPickRandom(): void
  onClosePicked(): void
  onNextBatch(): void
  onDismissItem(event: DatasetEvent): void
  enrichTopPlaces(items: DisplayItem[], intent: number): void
  beginRecommendation(
    locate: typeof getCurrentLocation,
    force?: boolean,
    locationSource?: 'current' | 'manual',
  ): void
  runRecommendation(
    intent: number,
    input: RecommendationInput,
    locate: typeof getCurrentLocation,
    locationSource?: 'current' | 'manual',
  ): Promise<void>
  loadMore(): Promise<void>
  onRetryLoadMore(): void
  onAddFavorite(event: DatasetEvent): Promise<void>
  onOpenDetail(event: DatasetEvent): void
  onOpenLocation(event: DatasetEvent): void
  onPhotoError(event: DatasetEvent): void
}

const radiusValues = [1_000, 3_000, 5_000, 10_000]
/** 与云函数 RESULT_PAGE_SIZE 对齐：不足整数页说明候选源已在本半径内穷尽。 */
const RECOMMEND_PAGE_SIZE = 10

/** 下一档更大的搜索半径；已是最大档则返回 0。 */
export function nextRadiusValue(current: number): number {
  const index = radiusValues.indexOf(current)
  return index >= 0 && index < radiusValues.length - 1 ? radiusValues[index + 1] : 0
}

/** 无法再翻页且结果不足整数页时，给出「扩大半径」建议（spec：变更条件需用户确认）。 */
export function widenSuggest(hasMore: boolean, itemCount: number, radiusMeters: number): number {
  if (hasMore || itemCount === 0 || itemCount % RECOMMEND_PAGE_SIZE === 0) return 0
  return nextRadiusValue(radiusMeters)
}
const travelValues: Array<{ label: string; value: TravelMode }> = [
  { label: '步行', value: 'walking' },
  { label: '骑行', value: 'bicycling' },
  { label: '驾车', value: 'driving' },
]

function textValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function finiteOptional(value: string): number | undefined {
  if (!value.trim()) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function options<T>(values: Array<{ label: string; value: T }>, selected: T): Array<SelectOption<T>> {
  return values.map(option => ({ ...option, selected: option.value === selected }))
}

function sceneOptions(selected: RecommendSceneId | undefined, suggested: RecommendSceneId): SceneOption[] {
  return RECOMMEND_SCENES.map(scene => ({
    id: scene.id,
    label: scene.label,
    emoji: scene.emoji,
    selected: selected === scene.id,
    suggested: scene.id === suggested,
  }))
}

function categoryOptions(selected: string, enabled = true) {
  return FIXED_RESTAURANT_CATEGORIES.map(category => ({
    label: category.label,
    value: category.id,
    selected: enabled && category.id === selected,
  }))
}

function radiusOptions(selected: number) {
  return options(radiusValues.map(value => ({ label: `${value / 1_000} 公里`, value })), selected)
}

function travelOptions(selected: TravelMode) {
  return options(travelValues, selected)
}

function visibleError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '暂时无法推荐，请稍后重试'
}

type RecommendationForm = Pick<RecommendationData,
  'preferenceMode' | 'category' | 'keywords' | 'budgetMin' | 'budgetMax' | 'maxMinutes' | 'radiusMeters' | 'travelMode'> & {
  scene?: RecommendSceneId
}
export type RecommendationInput = Omit<RecommendationRequest, 'center'>

export function buildRecommendationInput(data: RecommendationForm): RecommendationInput {
  const min = finiteOptional(data.budgetMin)
  const max = finiteOptional(data.budgetMax)
  const maxMinutes = finiteOptional(data.maxMinutes)
  const budget = min === undefined && max === undefined ? undefined : { min, max }
  const scene = data.preferenceMode === 'scene' ? data.scene : undefined
  const isRandom = data.preferenceMode === 'random'
    || data.preferenceMode === 'any'
    || scene === 'blind_box'
  return {
    ...(data.preferenceMode === 'category' ? { category: data.category } : {}),
    ...(data.preferenceMode === 'keywords' ? { keywords: data.keywords.trim() } : {}),
    ...(scene ? { scene } : {}),
    // 「不限」「随便吃」与「盲盒随便吃」都不带品类/关键词偏好：服务端按餐饮全品类检索。
    random: isRandom,
    radiusMeters: data.radiusMeters,
    travelMode: data.travelMode,
    ...(maxMinutes === undefined ? {} : { maxMinutes }),
    ...(budget === undefined ? {} : { budget }),
  }
}

const TRAVEL_LABELS: Record<TravelMode, string> = {
  walking: '步行',
  bicycling: '骑行',
  driving: '驾车',
}

const TRAVEL_QUICK_LABELS: Record<TravelMode, string> = {
  walking: '🚶 步行',
  bicycling: '🚲 骑行',
  driving: '🚗 驾车',
}

export interface BudgetPreset {
  id: 'any' | 'under50' | '50to100' | 'over100'
  label: string
  min: string
  max: string
}

export const BUDGET_PRESETS: readonly BudgetPreset[] = [
  { id: 'any', label: '预算不限', min: '', max: '' },
  { id: 'under50', label: '¥50内', min: '', max: '50' },
  { id: '50to100', label: '¥50-100', min: '50', max: '100' },
  { id: 'over100', label: '¥100+', min: '100', max: '' },
]

/** 顶部预算快捷胶囊文案。 */
export function formatBudgetQuickLabel(budgetMin: string, budgetMax: string): string {
  const min = finiteOptional(budgetMin)
  const max = finiteOptional(budgetMax)
  if (min === undefined && max === undefined) return '预算不限'
  if (min === undefined && max === 50) return '¥50内'
  if (min === 50 && max === 100) return '¥50-100'
  if (min === 100 && max === undefined) return '¥100+'
  if (min !== undefined && max !== undefined) return `¥${min}-${max}`
  if (max !== undefined) return `¥${max}内`
  return `¥${min}+`
}

/** 切换下一档预算预设；自定义区间时直接回到「预算不限」。 */
export function nextBudgetPreset(budgetMin: string, budgetMax: string): BudgetPreset {
  const min = finiteOptional(budgetMin)
  const max = finiteOptional(budgetMax)
  const normalizedMin = min === undefined ? '' : String(min)
  const normalizedMax = max === undefined ? '' : String(max)
  const idx = BUDGET_PRESETS.findIndex(p => p.min === normalizedMin && p.max === normalizedMax)
  if (idx < 0) return BUDGET_PRESETS[0]
  return BUDGET_PRESETS[(idx + 1) % BUDGET_PRESETS.length]
}

/** 循环切换下一档搜索半径。 */
export function cycleRadiusValue(current: number): number {
  const idx = radiusValues.indexOf(current)
  if (idx < 0) return radiusValues[0]
  return radiusValues[(idx + 1) % radiusValues.length]
}

/** 循环切换下一种出行方式。 */
export function cycleTravelMode(current: TravelMode): TravelMode {
  const modes: readonly TravelMode[] = ['walking', 'bicycling', 'driving']
  const idx = modes.indexOf(current)
  return modes[(idx + 1) % modes.length]
}

/** 统计抽屉内已激活的进阶筛选维度数（角标展示）。 */
export function countActiveFilters(data: RecommendationForm): number {
  let count = 0
  if (
    data.preferenceMode === 'category'
    || data.preferenceMode === 'random'
    || (data.preferenceMode === 'keywords' && data.keywords.trim().length > 0)
  ) {
    count += 1
  }
  if (finiteOptional(data.budgetMin) !== undefined || finiteOptional(data.budgetMax) !== undefined) {
    count += 1
  }
  if (finiteOptional(data.maxMinutes) !== undefined) {
    count += 1
  }
  return count
}

/** 生成抽屉底部主按钮实时文案，反馈当前命中数量。 */
export function buildDrawerCtaText(status: RecommendationStatus, count: number, hasMore: boolean): string {
  if (status === 'loading') return '正在实时筛选…'
  if (status === 'ready' && count > 0) {
    return hasMore ? `查看 ${count}+ 家实时推荐` : `查看 ${count} 家实时推荐`
  }
  if (status === 'empty') return '暂无匹配，调整条件试试'
  return '查看推荐结果'
}

function categoryLabel(category: string): string {
  return FIXED_RESTAURANT_CATEGORIES.find(option => option.id === category)?.label ?? ''
}

/** 折叠筛选条的一行摘要，例如「不限品类 · 5公里 · 驾车 · ≤30分钟」。 */
export function buildFilterSummary(data: RecommendationForm): string {
  const parts: string[] = []
  if (data.preferenceMode === 'scene' && data.scene) {
    parts.push(findRecommendScene(data.scene)?.label ?? '场景挑选')
  } else if (data.preferenceMode === 'random') parts.push('随便吃')
  else if (data.preferenceMode === 'keywords') parts.push(data.keywords.trim() ? `“${data.keywords.trim()}”` : '关键词')
  else if (data.preferenceMode === 'category') parts.push(categoryLabel(data.category) || '选品类')
  else parts.push('不限品类')
  parts.push(`${data.radiusMeters / 1_000}公里`)
  parts.push(TRAVEL_LABELS[data.travelMode])
  const maxMinutes = finiteOptional(data.maxMinutes)
  if (maxMinutes !== undefined) parts.push(`≤${maxMinutes}分钟`)
  const min = finiteOptional(data.budgetMin)
  const max = finiteOptional(data.budgetMax)
  if (min !== undefined || max !== undefined) {
    parts.push(`人均${min === undefined ? '不限' : min}-${max === undefined ? '不限' : max}元`)
  }
  return parts.join(' · ')
}

export function buildRecommendationRequest(data: RecommendationForm, center: GeoPoint): RecommendationRequest {
  return { ...buildRecommendationInput(data), center }
}

/** 筛选变更自动触发推荐的条件守卫：避免空关键词或明显倒挂数值打断输入体验。 */
export function shouldAutoRefreshFilters(input: RecommendationInput, preferenceMode: PreferenceMode): boolean {
  if (preferenceMode === 'keywords' && !input.keywords) return false
  if (input.maxMinutes !== undefined && (!Number.isFinite(input.maxMinutes) || input.maxMinutes <= 0)) return false
  if (input.budget) {
    const { min, max } = input.budget
    if (min !== undefined && (!Number.isFinite(min) || min < 0)) return false
    if (max !== undefined && (!Number.isFinite(max) || max < 0)) return false
    if (min !== undefined && max !== undefined && min > max) return false
  }
  return true
}

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

/** 展示口径跟随发起查询时的筛选快照，翻页项与首页项一致。 */
function displayCtx(input: RecommendationInput) {
  return {
    maxMinutes: input.maxMinutes,
    radiusMeters: input.radiusMeters,
    travelMode: input.travelMode,
  }
}

function enrichmentDisplay(place: Place): {
  oneLiner?: string
  signatureDishes: string[]
  enrichTags: string[]
} {
  const enrichment = place.enrichment
  if (!enrichment) return { signatureDishes: [], enrichTags: [] }
  return {
    ...(enrichment.oneLiner ? { oneLiner: enrichment.oneLiner } : {}),
    signatureDishes: enrichment.signatureDishes.slice(0, 3),
    enrichTags: [...enrichment.flavorTags, ...enrichment.sceneTags].slice(0, 3),
  }
}

/** 与 src/domain/recommendation 打分口径一致：有 maxMinutes 用时间，否则用距离/半径。 */
export function toDisplayItem(
  item: RecommendationItem,
  rankIndex: number,
  ctx: { maxMinutes?: number; radiusMeters: number; travelMode: TravelMode },
): DisplayItem {
  const maxMinutes = ctx.maxMinutes !== undefined && ctx.maxMinutes > 0 ? ctx.maxMinutes : undefined
  const bars: DisplayBars = {}
  if (maxMinutes !== undefined && item.travelMinutes !== undefined) {
    bars.proximity = Math.round(clamp01(1 - item.travelMinutes / maxMinutes) * 100)
    bars.proximityLabel = `路程 ${item.travelMinutes} 分钟`
  } else if (item.distanceMeters <= ctx.radiusMeters) {
    bars.proximity = Math.round(clamp01(1 - item.distanceMeters / ctx.radiusMeters) * 100)
    bars.proximityLabel = `距离 ${formatDistanceLabel(item.distanceMeters)}`
  } else if (item.travelMinutes !== undefined) {
    bars.proximityLabel = `路程 ${item.travelMinutes} 分钟`
  } else {
    bars.proximityLabel = `距离 ${formatDistanceLabel(item.distanceMeters)}`
  }
  if (item.place.rating !== undefined && item.place.rating > 0) {
    bars.rating = Math.round(clamp01(item.place.rating / 5) * 100)
    bars.ratingLabel = `评分 ${item.place.rating}`
  }
  // 步行/驾车时间用 chips 单独展示；骑行（无 chip 的方式）保留在 meta 行。
  const distanceText = formatDistanceLabel(item.distanceMeters)
  const metaText = ctx.travelMode === 'bicycling' && item.travelMinutes !== undefined
    ? `${distanceText} · 骑行约 ${item.travelMinutes} 分钟`
    : distanceText
  const rawPhoto = item.place.photos?.find(url => typeof url === 'string' && url.trim().length > 0)
  const photoUrl = rawPhoto ? normalizePhotoUrl(rawPhoto) : undefined
  return {
    ...item,
    ...bars,
    ...enrichmentDisplay(item.place),
    poiId: item.place.poiId,
    detailPath: buildShareDetailPath(item.place.poiId),
    added: false,
    rankIndex,
    scorePct: Math.round(item.score),
    metaText,
    coverEmoji: categoryEmoji(item.place),
    ...(photoUrl ? { photoUrl } : {}),
    ...(item.walkingMinutes !== undefined ? { walkText: `🚶 步行 ${item.walkingMinutes} 分钟` } : {}),
    ...(item.drivingMinutes !== undefined ? { driveText: `🚗 驾车 ${item.drivingMinutes} 分钟` } : {}),
    ...(item.place.averageCost !== undefined && item.place.averageCost > 0
      ? { costText: `人均 ¥${item.place.averageCost}` }
      : {}),
  }
}

/** 翻页追加：按 poiId 去重（高德相邻页可能重复返回），排名延续首页序号。 */
export function appendDisplayItems(
  existing: DisplayItem[],
  fetched: RecommendationItem[],
  ctx: { maxMinutes?: number; radiusMeters: number; travelMode: TravelMode },
): DisplayItem[] {
  const seen = new Set(existing.map(item => item.place.poiId))
  const added: DisplayItem[] = []
  for (const item of fetched) {
    if (seen.has(item.place.poiId)) continue
    seen.add(item.place.poiId)
    added.push(toDisplayItem(item, existing.length + added.length, ctx))
  }
  return added
}

/** 10 秒拍板抽取：优先避开上一次抽中的餐厅，保证连续点击能换店。 */
export function pickRandomItem(
  items: readonly DisplayItem[],
  excludePoiId?: string,
  randomFn: () => number = Math.random,
): DisplayItem | undefined {
  if (items.length === 0) return undefined
  const pool = items.length > 1 && excludePoiId
    ? items.filter(item => item.poiId !== excludePoiId)
    : items
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(randomFn() * pool.length)))
  return pool[index]
}

export const DICE_FACE_ROTATIONS: ReadonlyArray<{ x: number; y: number }> = [
  { x: 0, y: 0 },     // 0 front: 🍜 面食
  { x: 0, y: 180 },   // 1 back:  🍲 简餐/火锅
  { x: 0, y: -90 },   // 2 right: 🍢 烧烤
  { x: 0, y: 90 },    // 3 left:  🥩 烤肉
  { x: -90, y: 0 },   // 4 top:   🍣 日料
  { x: 90, y: 0 },    // 5 bottom: 🍔 汉堡/西餐
]

export function diceFaceForPlace(place: Place): number {
  const haystack = `${place.name} ${(place.categories ?? []).join(' ')} ${(place.tags ?? []).join(' ')}`
    .toLocaleLowerCase('zh-CN')
  if (/日料|日本料理|寿司|刺身|居酒屋|omakase/.test(haystack)) return 4
  if (/烤肉|牛排|和牛/.test(haystack)) return 3
  if (/烧烤|烤串|撸串|小龙虾|大排档/.test(haystack)) return 2
  if (/汉堡|披萨|炸鸡|西餐|快餐|麦当劳|肯德基|burger/.test(haystack)) return 5
  if (/火锅|麻辣烫|串串|炖|简餐|盖浇|炒菜|川菜|粤菜|湘菜/.test(haystack)) return 1
  if (/面|拉面|米线|粉|馄饨|饺/.test(haystack)) return 0
  let hash = 0
  for (let i = 0; i < place.poiId.length; i++) hash = (hash + place.poiId.charCodeAt(i)) % 6
  return hash
}

export function computeDiceTargetRotation(
  current: { x: number; y: number },
  faceIndex: number,
): { x: number; y: number; transform: string } {
  const safeIdx = ((Math.trunc(faceIndex) % 6) + 6) % 6
  const target = DICE_FACE_ROTATIONS[safeIdx]
  const curXMod = ((current.x % 360) + 360) % 360
  const curYMod = ((current.y % 360) + 360) % 360
  const targetXMod = ((target.x % 360) + 360) % 360
  const targetYMod = ((target.y % 360) + 360) % 360
  const x = current.x + 2 * 360 + ((targetXMod - curXMod + 360) % 360)
  const y = current.y + 3 * 360 + ((targetYMod - curYMod + 360) % 360)
  return { x, y, transform: `rotateX(${x}deg) rotateY(${y}deg)` }
}

/** 生成骰子面展示用的短店名：去掉末尾括号分店后缀并限制在 7 字内。 */
export function shortDiceName(name: string): string {
  const trimmed = name.trim()
  const base = trimmed.replace(/[（(][^()（）]{1,20}[)）]\s*$/, '').trim()
  const clean = base.length >= 2 ? base : trimmed
  return clean.length > 7 ? `${clean.slice(0, 6)}…` : clean
}

function toDiceFaceItem(item: DisplayItem): DiceFaceItem {
  return {
    poiId: item.poiId,
    shortName: shortDiceName(item.place.name),
    emoji: item.coverEmoji,
    ...(item.photoUrl ? { photoUrl: item.photoUrl } : {}),
    ...(item.costText ? { costText: item.costText } : {}),
  }
}

/** 策略 1：从全量候选中公平抽出 winner 后，动态选取其余 5 家陪跑餐厅贴满 6 面骰子。 */
export function buildDiceFaces(
  items: readonly DisplayItem[],
  winner: DisplayItem,
  randomFn: () => number = Math.random,
): { faces: DiceFaceItem[]; winnerFaceIndex: number } {
  const winnerFaceIndex = Math.min(5, Math.max(0, Math.floor(randomFn() * 6)))
  const others = items.filter(item => item.poiId !== winner.poiId)
  for (let i = others.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.max(0, Math.floor(randomFn() * (i + 1))))
    ;[others[i], others[j]] = [others[j], others[i]]
  }
  const fillerPool = [...others, winner]
  let fillerCursor = 0
  const faces: DiceFaceItem[] = Array.from({ length: 6 }, (_, idx) => {
    if (idx === winnerFaceIndex) return toDiceFaceItem(winner)
    const source = fillerPool[fillerCursor % fillerPool.length]
    fillerCursor += 1
    return toDiceFaceItem(source)
  })
  return { faces, winnerFaceIndex }
}

/** 换一批：把当前靠前的 batchSize 家移到后面，让后面的候选餐厅立刻顶到首屏。 */
export function rotateBatchItems(items: readonly DisplayItem[], batchSize = 3): DisplayItem[] {
  if (items.length <= 1) return [...items]
  const step = Math.min(batchSize, Math.max(1, items.length - 1))
  return [...items.slice(step), ...items.slice(0, step)]
}

/** 将异步富化后的公共门店摘要回填到当前展示列表。 */
export function applyEnrichedPlaces(
  items: readonly DisplayItem[],
  enrichedPlaces: readonly Place[],
): DisplayItem[] {
  if (enrichedPlaces.length === 0) return [...items]
  const byId = new Map(enrichedPlaces.map(place => [place.poiId, place]))
  return items.map(item => {
    const fresh = byId.get(item.poiId)
    if (!fresh?.enrichment) return item
    return {
      ...item,
      place: { ...item.place, enrichment: fresh.enrichment },
      ...enrichmentDisplay(fresh),
    }
  })
}

export function createRecommendationController(deps: {
  recommendPlaces(request: RecommendationRequest): Promise<RecommendationResult>
}) {
  let latestIntent = 0
  const beginIntent = () => ++latestIntent
  const isCurrent = (intent: number) => intent === latestIntent
  return {
    beginIntent,
    isCurrent,
    currentIntent: () => latestIntent,
    async locateAndRecommend(
      intent: number,
      input: RecommendationInput,
      locate: () => Promise<GeoPoint>,
    ): Promise<
      | { status: 'success'; result: RecommendationResult; center: GeoPoint }
      | { status: 'locationRequired' }
      | undefined
    > {
      if (!isCurrent(intent)) return undefined
      let center: GeoPoint
      try {
        center = await locate()
      } catch {
        return isCurrent(intent) ? { status: 'locationRequired' } : undefined
      }
      if (!isCurrent(intent)) return undefined
      try {
        const result = await deps.recommendPlaces({ ...input, center })
        return isCurrent(intent) ? { status: 'success', result, center } : undefined
      } catch (error) {
        if (!isCurrent(intent)) return undefined
        throw error
      }
    },
  }
}

const controller = createRecommendationController({ recommendPlaces })

const MAX_REQUEST_PAGE = 10
const MAX_EXCLUDE_POI_IDS = 200

export interface RecommendPagerQuery {
  input: RecommendationInput
  center: GeoPoint
}

/** 推荐页翻页缓冲与预加载控制器：保证每次上滑优先补足一整页并提前在后台静默预取下一批。 */
export function createRecommendPager(deps: {
  fetchPage(request: RecommendationRequest): Promise<RecommendationResult>
  pageSize?: number
  maxBatchRequests?: number
}) {
  const pageSize = deps.pageSize ?? RECOMMEND_PAGE_SIZE
  const maxBatchRequests = deps.maxBatchRequests ?? 3
  let generation = 0
  let query: (RecommendPagerQuery & { nextPage: number }) | undefined
  let shownPoiIds = new Set<string>()
  let buffer: DisplayItem[] = []
  let sourceHasMore = false
  let inFlight: Promise<void> | undefined

  const remainingHasMore = () => buffer.length > 0 || sourceHasMore

  const fillBuffer = async (targetCount: number, silent: boolean): Promise<void> => {
    const gen = generation
    if (inFlight) {
      await inFlight
      if (gen !== generation) return
      if (buffer.length >= targetCount || !sourceHasMore) return
    }

    const run = (async () => {
      for (let attempt = 0; attempt < maxBatchRequests; attempt++) {
        if (gen !== generation || !query || !sourceHasMore || buffer.length >= targetCount || query.nextPage > MAX_REQUEST_PAGE) {
          break
        }
        const requestPage = query.nextPage
        const excludePoiIds = [
          ...shownPoiIds,
          ...buffer.map(item => item.poiId),
        ].slice(-MAX_EXCLUDE_POI_IDS)
        const result = await deps.fetchPage({
          ...query.input,
          center: query.center,
          page: requestPage,
          ...(excludePoiIds.length > 0 ? { excludePoiIds } : {}),
        })
        if (gen !== generation || !query) return
        query.nextPage = requestPage + 1
        sourceHasMore = result.hasMore === true && query.nextPage <= MAX_REQUEST_PAGE

        const seen = new Set<string>([
          ...shownPoiIds,
          ...buffer.map(item => item.poiId),
        ])
        const ctx = displayCtx(query.input)
        let appended = 0
        for (const item of result.items) {
          if (seen.has(item.place.poiId)) continue
          seen.add(item.place.poiId)
          buffer.push(toDisplayItem(item, shownPoiIds.size + buffer.length, ctx))
          appended += 1
        }
        if (appended === 0 && !sourceHasMore) break
      }
    })()

    inFlight = run
    try {
      await run
    } catch (error) {
      if (!silent) throw error
    } finally {
      if (inFlight === run) inFlight = undefined
    }
  }

  return {
    reset(nextQuery: RecommendPagerQuery, initialItems: readonly DisplayItem[], initialHasMore: boolean) {
      generation += 1
      query = { ...nextQuery, nextPage: 2 }
      shownPoiIds = new Set(initialItems.map(item => item.poiId))
      buffer = []
      inFlight = undefined
      sourceHasMore = initialHasMore && 2 <= MAX_REQUEST_PAGE
    },

    clear() {
      generation += 1
      query = undefined
      shownPoiIds = new Set<string>()
      buffer = []
      inFlight = undefined
      sourceHasMore = false
    },

    dismiss(poiId: string) {
      if (!poiId) return
      shownPoiIds.add(poiId)
      buffer = buffer.filter(item => item.poiId !== poiId)
    },

    hasBuffered(): boolean {
      return buffer.length >= pageSize || (!sourceHasMore && buffer.length > 0)
    },

    hasMore(): boolean {
      return remainingHasMore()
    },

    prefetch(): void {
      if (!query || !sourceHasMore || buffer.length >= pageSize || inFlight) return
      void fillBuffer(pageSize, true)
    },

    async takeNextPage(currentCount: number): Promise<{ items: DisplayItem[]; hasMore: boolean }> {
      if (!query) return { items: [], hasMore: false }
      const gen = generation
      if (buffer.length < pageSize && (sourceHasMore || inFlight)) {
        await fillBuffer(pageSize, false)
      }
      if (gen !== generation) return { items: [], hasMore: false }
      const taken = buffer.splice(0, pageSize).map((item, index) => ({
        ...item,
        rankIndex: currentCount + index,
      }))
      for (const item of taken) shownPoiIds.add(item.poiId)
      return { items: taken, hasMore: remainingHasMore() }
    },
  }
}

const pager = createRecommendPager({ fetchPage: recommendPlaces })

export function createRecommendationSubmitter() {
  let pending = false
  return {
    async run<T>(operation: () => Promise<T>): Promise<T | undefined> {
      if (pending) return undefined
      pending = true
      try {
        return await operation()
      } finally {
        pending = false
      }
    },
  }
}

const submitter = createRecommendationSubmitter()

const suggestedOnInit = defaultSceneForHour(new Date().getHours())

const initialData: RecommendationData = {
  theme: readTheme(),
  status: 'idle',
  preferenceMode: 'scene',
  scene: suggestedOnInit,
  sceneOptions: sceneOptions(suggestedOnInit, suggestedOnInit),
  category: 'hotpot',
  keywords: '',
  budgetMin: '',
  budgetMax: '',
  maxMinutes: '',
  radiusMeters: 5_000,
  travelMode: 'driving',
  categoryOptions: categoryOptions('hotpot', false),
  radiusOptions: radiusOptions(5_000),
  travelOptions: travelOptions('driving'),
  items: [],
  pickedItem: null,
  pickModalOpen: false,
  pickRolling: false,
  diceFaces: [],
  diceTransform: 'rotateX(-16deg) rotateY(22deg)',
  diceLanded: false,
  rollingPreviewName: '',
  rollingPreviewMeta: '',
  stale: false,
  sourceUpdatedAt: '',
  errorMessage: '',
  savingPoiId: '',
  filtersOpen: false,
  filterSummary: buildFilterSummary({
    preferenceMode: 'scene',
    scene: suggestedOnInit,
    category: 'hotpot',
    keywords: '',
    budgetMin: '',
    budgetMax: '',
    maxMinutes: '',
    radiusMeters: 5_000,
    travelMode: 'driving',
  }),
  locationSource: 'current',
  radiusQuickLabel: '5公里',
  travelQuickLabel: '🚗 驾车',
  budgetQuickLabel: '预算不限',
  budgetActive: false,
  activeFilterCount: 0,
  drawerCtaText: '查看推荐结果',
  hasMore: false,
  loadingMore: false,
  loadMoreError: '',
  widenRadiusMeters: 0,
}

if (typeof Page === 'function') {
  Page<RecommendationPage>({
    data: initialData,

    onLoad(this: RecommendationPage) {
      syncPageTheme(this)
      this.values = { keywords: '', budgetMin: '', budgetMax: '', maxMinutes: '' }
      const suggested = defaultSceneForHour(new Date().getHours())
      const sceneDef = findRecommendScene(suggested)
      const travelMode = sceneDef?.defaultTravelMode ?? this.data.travelMode
      const maxMinutes = sceneDef?.defaultMaxMinutes ? String(sceneDef.defaultMaxMinutes) : ''
      this.values.maxMinutes = maxMinutes
      this.setData({
        preferenceMode: 'scene',
        scene: suggested,
        sceneOptions: sceneOptions(suggested, suggested),
        travelMode,
        travelOptions: travelOptions(travelMode),
        maxMinutes,
      })
      this.refreshFilterSummary()
      this.beginRecommendation(getCurrentLocation, false, 'current')
    },

    onShow(this: RecommendationPage) {
      const theme = syncPageTheme(this)
      this.getTabBar?.()?.setData({ selected: 1, hidden: this.data.filtersOpen || this.data.pickModalOpen, theme })
    },

    onHide(this: RecommendationPage) {
      this.clearPickTimers()
      this.getTabBar?.()?.setData({ hidden: false })
    },

    onUnload(this: RecommendationPage) {
      this.clearFilterDebounce()
      this.clearPickTimers()
      this.getTabBar?.()?.setData({ hidden: false })
    },

    onReachBottom(this: RecommendationPage) {
      void this.loadMore()
    },

    clearFilterDebounce(this: RecommendationPage) {
      if (this.filterDebounceTimer !== undefined) {
        clearTimeout(this.filterDebounceTimer)
        this.filterDebounceTimer = undefined
      }
    },

    clearPickTimers(this: RecommendationPage) {
      this.pickRollSeq = (this.pickRollSeq ?? 0) + 1
      if (this.pickRollDelayTimer !== undefined) {
        clearTimeout(this.pickRollDelayTimer)
        this.pickRollDelayTimer = undefined
      }
      if (this.pickSettleTimer !== undefined) {
        clearTimeout(this.pickSettleTimer)
        this.pickSettleTimer = undefined
      }
      if (this.pickFinishTimer !== undefined) {
        clearTimeout(this.pickFinishTimer)
        this.pickFinishTimer = undefined
      }
      if (this.pickPreviewTimer !== undefined) {
        clearInterval(this.pickPreviewTimer)
        this.pickPreviewTimer = undefined
      }
    },

    refreshOnFilterChange(this: RecommendationPage) {
      this.clearFilterDebounce()
      this.refreshFilterSummary()
      const input = buildRecommendationInput({ ...this.data, ...this.values! })
      if (!shouldAutoRefreshFilters(input, this.data.preferenceMode)) return
      const center = this.lastCenter ?? this.lastQuery?.center
      if (this.data.status === 'locationRequired' && !center) return
      this.beginRecommendation(center ? () => Promise.resolve(center) : getCurrentLocation, true)
    },

    scheduleFilterRefresh(this: RecommendationPage, delayMs = 600) {
      this.clearFilterDebounce()
      this.filterDebounceTimer = setTimeout(() => {
        this.filterDebounceTimer = undefined
        this.refreshOnFilterChange()
      }, delayMs)
    },

    onFilterInputCommit(this: RecommendationPage) {
      if (this.values) {
        this.setData({
          keywords: this.values.keywords,
          budgetMin: this.values.budgetMin,
          budgetMax: this.values.budgetMax,
          maxMinutes: this.values.maxMinutes,
        })
      }
      this.refreshOnFilterChange()
    },

    onScene(this: RecommendationPage, event: DatasetEvent) {
      this.clearFilterDebounce()
      const id = textValue(event.currentTarget.dataset.scene) as RecommendSceneId
      const sceneDef = findRecommendScene(id)
      if (!sceneDef) return
      const suggested = defaultSceneForHour(new Date().getHours())
      const travelMode = sceneDef.defaultTravelMode ?? 'driving'
      const maxMinutes = sceneDef.defaultMaxMinutes !== undefined ? String(sceneDef.defaultMaxMinutes) : ''
      this.values!.maxMinutes = maxMinutes
      this.setData({
        preferenceMode: 'scene',
        scene: id,
        sceneOptions: sceneOptions(id, suggested),
        categoryOptions: categoryOptions(this.data.category, false),
        travelMode,
        travelOptions: travelOptions(travelMode),
        maxMinutes,
      })
      this.refreshFilterSummary()
      const center = this.lastCenter ?? this.lastQuery?.center
      this.beginRecommendation(center ? () => Promise.resolve(center) : getCurrentLocation, true)
    },

    onCategory(this: RecommendationPage, event: DatasetEvent) {
      const category = textValue(event.currentTarget.dataset.category)
      const suggested = defaultSceneForHour(new Date().getHours())
      this.setData({
        preferenceMode: 'category',
        scene: undefined,
        sceneOptions: sceneOptions(undefined, suggested),
        category,
        categoryOptions: categoryOptions(category),
      })
      this.refreshOnFilterChange()
    },

    onAnyCategory(this: RecommendationPage) {
      if (this.data.preferenceMode !== 'any') {
        const suggested = defaultSceneForHour(new Date().getHours())
        this.setData({
          preferenceMode: 'any',
          scene: undefined,
          sceneOptions: sceneOptions(undefined, suggested),
          categoryOptions: categoryOptions(this.data.category, false),
        })
        this.refreshOnFilterChange()
      }
    },

    setFiltersOpen(this: RecommendationPage, open: boolean) {
      if (open && this.values) {
        this.setData({
          keywords: this.values.keywords,
          budgetMin: this.values.budgetMin,
          budgetMax: this.values.budgetMax,
          maxMinutes: this.values.maxMinutes,
        })
      }
      this.refreshFilterSummary()
      this.setData({ filtersOpen: open })
      this.getTabBar?.()?.setData({ hidden: open || this.data.pickModalOpen })
    },

    onToggleFilters(this: RecommendationPage) {
      this.setFiltersOpen(!this.data.filtersOpen)
    },

    onCloseFilters(this: RecommendationPage) {
      this.setFiltersOpen(false)
    },

    onStopPropagation(this: RecommendationPage) {
      // 阻止抽屉主体点击冒泡触发遮罩收起。
    },

    onCycleRadius(this: RecommendationPage) {
      const radiusMeters = cycleRadiusValue(this.data.radiusMeters)
      this.setData({ radiusMeters, radiusOptions: radiusOptions(radiusMeters) })
      this.refreshOnFilterChange()
    },

    onCycleTravelMode(this: RecommendationPage) {
      const travelMode = cycleTravelMode(this.data.travelMode)
      this.setData({ travelMode, travelOptions: travelOptions(travelMode) })
      this.refreshOnFilterChange()
    },

    onCycleBudgetPreset(this: RecommendationPage) {
      const next = nextBudgetPreset(this.values!.budgetMin, this.values!.budgetMax)
      this.values!.budgetMin = next.min
      this.values!.budgetMax = next.max
      this.setData({ budgetMin: next.min, budgetMax: next.max })
      this.refreshOnFilterChange()
    },

    onResetFilters(this: RecommendationPage) {
      this.clearFilterDebounce()
      this.values = { keywords: '', budgetMin: '', budgetMax: '', maxMinutes: '' }
      const suggested = defaultSceneForHour(new Date().getHours())
      const targetScene = this.data.scene ?? suggested
      const sceneDef = findRecommendScene(targetScene)
      const travelMode = sceneDef?.defaultTravelMode ?? 'driving'
      const maxMinutes = sceneDef?.defaultMaxMinutes !== undefined ? String(sceneDef.defaultMaxMinutes) : ''
      this.values.maxMinutes = maxMinutes
      this.setData({
        preferenceMode: 'scene',
        scene: targetScene,
        sceneOptions: sceneOptions(targetScene, suggested),
        categoryOptions: categoryOptions(this.data.category, false),
        keywords: '',
        budgetMin: '',
        budgetMax: '',
        maxMinutes,
        radiusMeters: 5_000,
        radiusOptions: radiusOptions(5_000),
        travelMode,
        travelOptions: travelOptions(travelMode),
      })
      this.refreshOnFilterChange()
    },

    refreshFilterSummary(this: RecommendationPage) {
      const form = { ...this.data, ...this.values! }
      const budgetActive = finiteOptional(form.budgetMin) !== undefined || finiteOptional(form.budgetMax) !== undefined
      this.setData({
        filterSummary: buildFilterSummary(form),
        radiusQuickLabel: `${form.radiusMeters / 1_000}公里`,
        travelQuickLabel: TRAVEL_QUICK_LABELS[form.travelMode],
        budgetQuickLabel: formatBudgetQuickLabel(form.budgetMin, form.budgetMax),
        budgetActive,
        activeFilterCount: countActiveFilters(form),
        drawerCtaText: buildDrawerCtaText(this.data.status, this.data.items.length, this.data.hasMore),
      })
    },

    onKeywordFocus(this: RecommendationPage) {
      // Switch preference mode on focus (before typing) — setData during composition clears iOS inputs.
      if (this.data.preferenceMode !== 'keywords') {
        const suggested = defaultSceneForHour(new Date().getHours())
        this.setData({
          preferenceMode: 'keywords',
          scene: undefined,
          sceneOptions: sceneOptions(undefined, suggested),
          categoryOptions: categoryOptions(this.data.category, false),
        })
      }
    },

    onKeywordInput(this: RecommendationPage, event: InputEvent) {
      const keywords = textValue(event.detail.value)
      this.values!.keywords = keywords
      if (keywords.trim()) this.scheduleFilterRefresh(800)
      else this.clearFilterDebounce()
    },

    onRandom(this: RecommendationPage) {
      const suggested = defaultSceneForHour(new Date().getHours())
      this.setData({
        preferenceMode: 'random',
        scene: undefined,
        sceneOptions: sceneOptions(undefined, suggested),
        categoryOptions: categoryOptions(this.data.category, false),
      })
      this.refreshOnFilterChange()
    },

    onBudgetMinInput(this: RecommendationPage, event: InputEvent) {
      this.values!.budgetMin = textValue(event.detail.value)
      this.scheduleFilterRefresh(600)
    },

    onBudgetMaxInput(this: RecommendationPage, event: InputEvent) {
      this.values!.budgetMax = textValue(event.detail.value)
      this.scheduleFilterRefresh(600)
    },

    onMaxMinutesInput(this: RecommendationPage, event: InputEvent) {
      this.values!.maxMinutes = textValue(event.detail.value)
      this.scheduleFilterRefresh(600)
    },

    onRadius(this: RecommendationPage, event: DatasetEvent) {
      const radiusMeters = Number(event.currentTarget.dataset.radius)
      if (radiusValues.includes(radiusMeters)) {
        this.setData({ radiusMeters, radiusOptions: radiusOptions(radiusMeters) })
        this.refreshOnFilterChange()
      }
    },

    onTravelMode(this: RecommendationPage, event: DatasetEvent) {
      const value = textValue(event.currentTarget.dataset.mode)
      if (value === 'walking' || value === 'bicycling' || value === 'driving') {
        this.setData({ travelMode: value, travelOptions: travelOptions(value) })
        this.refreshOnFilterChange()
      }
    },

    onRecommend(this: RecommendationPage) {
      this.clearFilterDebounce()
      this.setData({ locationSource: 'current' })
      this.beginRecommendation(getCurrentLocation, true, 'current')
    },

    onManualLocation(this: RecommendationPage) {
      this.clearFilterDebounce()
      this.beginRecommendation(chooseManualLocation, true, 'manual')
    },

    onWidenRadius(this: RecommendationPage) {
      this.clearFilterDebounce()
      const next = nextRadiusValue(this.data.radiusMeters)
      if (!next || this.data.status === 'loading') return
      // 复用上次查询中心（手动选点不变回定位），仅扩大半径重新搜索。
      const center = this.lastCenter ?? this.lastQuery?.center
      this.setData({ radiusMeters: next, radiusOptions: radiusOptions(next) })
      this.refreshFilterSummary()
      this.beginRecommendation(center ? () => Promise.resolve(center) : getCurrentLocation)
    },

    onPickRandom(this: RecommendationPage) {
      if (this.data.pickRolling) return
      const chosen = pickRandomItem(this.data.items, this.data.pickedItem?.poiId)
      if (!chosen) return
      this.clearPickTimers()
      const seq = (this.pickRollSeq = (this.pickRollSeq ?? 0) + 1)
      const { faces, winnerFaceIndex } = buildDiceFaces(this.data.items, chosen)
      const startRot = this.diceRot ?? { x: -16, y: 22 }
      const nextRot = computeDiceTargetRotation(startRot, winnerFaceIndex)
      this.diceRot = { x: nextRot.x, y: nextRot.y }

      wx.vibrateShort?.({ type: 'light', fail: () => undefined })

      const pool = this.data.items
      let previewCursor = 0
      const updatePreview = () => {
        if (!pool.length) return
        const sample = pool[previewCursor % pool.length]
        previewCursor += 1
        this.setData({
          rollingPreviewName: `${sample.coverEmoji} ${sample.place.name}`,
          rollingPreviewMeta: sample.costText ? `${sample.metaText} · ${sample.costText}` : sample.metaText,
        })
      }

      this.setData({
        pickModalOpen: true,
        pickRolling: true,
        diceFaces: faces,
        diceLanded: false,
        pickedItem: null,
        diceTransform: `rotateX(${startRot.x}deg) rotateY(${startRot.y}deg)`,
        rollingPreviewName: `${chosen.coverEmoji} ${chosen.place.name}`,
        rollingPreviewMeta: chosen.costText ? `${chosen.metaText} · ${chosen.costText}` : chosen.metaText,
      })

      this.getTabBar?.()?.setData({ hidden: true })
      this.pickRollDelayTimer = setTimeout(() => {
        this.pickRollDelayTimer = undefined
        if (seq !== this.pickRollSeq || !this.data.pickModalOpen) return
        this.setData({ diceTransform: nextRot.transform })
      }, 40)

      this.pickPreviewTimer = setInterval(() => {
        if (seq !== this.pickRollSeq || !this.data.pickModalOpen) return
        updatePreview()
      }, 120)

      this.pickSettleTimer = setTimeout(() => {
        this.pickSettleTimer = undefined
        if (this.pickPreviewTimer !== undefined) {
          clearInterval(this.pickPreviewTimer)
          this.pickPreviewTimer = undefined
        }
        if (seq !== this.pickRollSeq || !this.data.pickModalOpen) return
        this.setData({
          diceLanded: true,
          rollingPreviewName: `🎯 ${chosen.coverEmoji} ${chosen.place.name}`,
          rollingPreviewMeta: chosen.costText ? `${chosen.metaText} · ${chosen.costText}` : chosen.metaText,
        })
      }, 1140)

      this.pickFinishTimer = setTimeout(() => {
        this.pickFinishTimer = undefined
        if (seq !== this.pickRollSeq || !this.data.pickModalOpen) return
        wx.vibrateShort?.({ type: 'medium', fail: () => undefined })
        this.setData({
          pickRolling: false,
          pickedItem: chosen,
          rollingPreviewName: '',
          rollingPreviewMeta: '',
        })
        void pickRecommendation(chosen.poiId, this.data.scene).catch(() => undefined)
      }, 1380)
    },

    onClosePicked(this: RecommendationPage) {
      this.clearPickTimers()
      this.setData({
        pickModalOpen: false,
        pickRolling: false,
        diceFaces: [],
        diceLanded: false,
        pickedItem: null,
        rollingPreviewName: '',
        rollingPreviewMeta: '',
      })
      this.getTabBar?.()?.setData({ hidden: this.data.filtersOpen })
    },

    onNextBatch(this: RecommendationPage) {
      if (this.data.items.length > 3) {
        this.clearPickTimers()
        this.setData({
          items: rotateBatchItems(this.data.items, 3),
          pickModalOpen: false,
          pickRolling: false,
          diceFaces: [],
          diceLanded: false,
          pickedItem: null,
          rollingPreviewName: '',
          rollingPreviewMeta: '',
        })
        this.getTabBar?.()?.setData({ hidden: this.data.filtersOpen })
        return
      }
      if (this.data.hasMore && !this.data.loadingMore) {
        void this.loadMore()
        return
      }
      this.onPickRandom()
    },

    onDismissItem(this: RecommendationPage, event: DatasetEvent) {
      const poiId = textValue(event.currentTarget.dataset.poiId)
      if (!poiId) return
      pager.dismiss(poiId)
      const remaining = this.data.items
        .filter(item => item.poiId !== poiId)
        .map((item, index) => ({ ...item, rankIndex: index }))
      const dismissingPicked = this.data.pickedItem?.poiId === poiId
      if (dismissingPicked) this.clearPickTimers()
      const pickedItem = dismissingPicked ? null : this.data.pickedItem
      const pickModalOpen = dismissingPicked ? false : this.data.pickModalOpen
      const nextStatus: RecommendationStatus = remaining.length ? 'ready' : 'empty'
      this.setData({
        items: remaining,
        pickedItem,
        pickModalOpen,
        ...(dismissingPicked ? { pickRolling: false, diceFaces: [], diceLanded: false, rollingPreviewName: '', rollingPreviewMeta: '' } : {}),
        status: nextStatus,
        drawerCtaText: buildDrawerCtaText(nextStatus, remaining.length, this.data.hasMore),
      })
      if (!pickModalOpen) {
        this.getTabBar?.()?.setData({ hidden: this.data.filtersOpen })
      }
      void dismissRecommendation(poiId, this.data.scene).catch(() => undefined)
      pager.prefetch()
      if (remaining.length < 3 && this.data.hasMore && !this.data.loadingMore) {
        void this.loadMore()
      }
    },

    enrichTopPlaces(this: RecommendationPage, items: DisplayItem[], intent: number) {
      const missingPoiIds = items
        .filter(item => !item.place.enrichment)
        .slice(0, 3)
        .map(item => item.poiId)
      if (missingPoiIds.length === 0) return
      void enrichPublicPlaces(missingPoiIds)
        .then(enriched => {
          if (!controller.isCurrent(intent) || enriched.length === 0) return
          const updated = applyEnrichedPlaces(this.data.items, enriched)
          const pickedItem = this.data.pickedItem
            ? applyEnrichedPlaces([this.data.pickedItem], enriched)[0]
            : null
          this.setData({ items: updated, ...(pickedItem ? { pickedItem } : {}) })
        })
        .catch(() => undefined)
    },

    beginRecommendation(
      this: RecommendationPage,
      locate: typeof getCurrentLocation,
      force = false,
      locationSource?: 'current' | 'manual',
    ) {
      if (!force && this.data.status === 'loading') return
      const intent = controller.beginIntent()
      const input = buildRecommendationInput({ ...this.data, ...this.values! })
      if (this.data.preferenceMode === 'keywords' && !input.keywords) {
        this.setData({ status: 'error', errorMessage: '请输入想吃的关键词' })
        return
      }
      this.refreshFilterSummary()
      this.lastQuery = undefined
      this.clearPickTimers()
      pager.clear()
      this.setData({
        status: 'loading', items: [], pickedItem: null,
        pickModalOpen: false, pickRolling: false, diceFaces: [], diceLanded: false, rollingPreviewName: '', rollingPreviewMeta: '',
        stale: false, errorMessage: '',
        hasMore: false, loadingMore: false, loadMoreError: '', widenRadiusMeters: 0,
        drawerCtaText: buildDrawerCtaText('loading', 0, false),
      })
      this.getTabBar?.()?.setData({ hidden: this.data.filtersOpen })
      if (force) {
        void this.runRecommendation(intent, input, locate, locationSource)
        return
      }
      void submitter.run(() => this.runRecommendation(intent, input, locate, locationSource))
    },

    async runRecommendation(
      this: RecommendationPage,
      intent: number,
      input: RecommendationInput,
      locate: typeof getCurrentLocation,
      locationSource?: 'current' | 'manual',
    ) {
      try {
        const outcome = await controller.locateAndRecommend(intent, input, locate)
        if (!outcome || !controller.isCurrent(intent)) return
        if (outcome.status === 'locationRequired') {
          this.setData({
            status: 'locationRequired',
            errorMessage: '',
            drawerCtaText: buildDrawerCtaText('locationRequired', 0, false),
          })
          return
        }
        const { result, center } = outcome
        this.lastCenter = center
        this.lastQuery = { input, center, page: 1 }
        const items = result.items.map((item, index) => toDisplayItem(item, index, displayCtx(input)))
        const nextStatus: RecommendationStatus = items.length ? 'ready' : 'empty'
        const hasMore = result.hasMore === true
        pager.reset({ input, center }, items, hasMore)
        this.setData({
          status: nextStatus,
          items,
          pickedItem: null,
          stale: result.stale,
          sourceUpdatedAt: result.sourceUpdatedAt,
          hasMore,
          widenRadiusMeters: widenSuggest(hasMore, items.length, input.radiusMeters),
          drawerCtaText: buildDrawerCtaText(nextStatus, items.length, hasMore),
          ...(locationSource ? { locationSource } : {}),
        })
        this.enrichTopPlaces(items, intent)
        pager.prefetch()
      } catch (error) {
        if (!controller.isCurrent(intent)) return
        this.setData({
          status: 'error',
          errorMessage: visibleError(error),
          drawerCtaText: buildDrawerCtaText('error', 0, false),
        })
      }
    },

    async loadMore(this: RecommendationPage) {
      const query = this.lastQuery
      if (this.data.status !== 'ready' || !query || !this.data.hasMore || this.data.loadingMore || this.takingMore) return
      const intent = controller.currentIntent()
      this.takingMore = true
      const buffered = pager.hasBuffered()
      if (!buffered) {
        this.setData({ loadingMore: true, loadMoreError: '' })
      }
      try {
        const next = await pager.takeNextPage(this.data.items.length)
        if (!controller.isCurrent(intent)) return
        const updatedItems = [...this.data.items, ...next.items]
        const total = updatedItems.length
        this.setData({
          items: updatedItems,
          hasMore: next.hasMore,
          loadMoreError: '',
          widenRadiusMeters: widenSuggest(next.hasMore, total, query.input.radiusMeters),
          drawerCtaText: buildDrawerCtaText('ready', total, next.hasMore),
        })
        if (next.items.length > 0) this.enrichTopPlaces(next.items, intent)
        pager.prefetch()
      } catch {
        if (controller.isCurrent(intent)) {
          this.setData({ loadMoreError: '加载更多失败，点击重试' })
        }
      } finally {
        this.takingMore = false
        if (controller.isCurrent(intent) && this.data.loadingMore) {
          this.setData({ loadingMore: false })
        }
      }
    },

    onRetryLoadMore(this: RecommendationPage) {
      void this.loadMore()
    },

    async onAddFavorite(this: RecommendationPage, event: DatasetEvent) {
      const poiId = textValue(event.currentTarget.dataset.poiId)
      if (!poiId || this.data.savingPoiId) return
      this.setData({ savingPoiId: poiId, errorMessage: '' })
      try {
        const result = await addFavoriteBatch([poiId])
        const completed = result.created.includes(poiId) || result.existing.includes(poiId)
        if (completed) {
          this.setData({
            items: this.data.items.map(item => item.place.poiId === poiId ? { ...item, added: true } : item),
            ...(this.data.pickedItem?.poiId === poiId ? { pickedItem: { ...this.data.pickedItem, added: true } } : {}),
          })
        } else {
          this.setData({ errorMessage: '收藏失败，请重试' })
        }
      } catch (error) {
        this.setData({ errorMessage: visibleError(error) })
      } finally {
        this.setData({ savingPoiId: '' })
      }
    },

    onOpenDetail(this: RecommendationPage, event: DatasetEvent) {
      const url = textValue(event.currentTarget.dataset.url)
      if (!url) return
      wx.navigateTo({ url })
    },

    onOpenLocation(this: RecommendationPage, event: DatasetEvent) {
      const latitude = Number(event.currentTarget.dataset.latitude)
      const longitude = Number(event.currentTarget.dataset.longitude)
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return
      wx.openLocation({
        latitude,
        longitude,
        name: textValue(event.currentTarget.dataset.name),
        address: textValue(event.currentTarget.dataset.address),
        scale: 16,
      })
    },

    onPhotoError(this: RecommendationPage, event: DatasetEvent) {
      const poiId = textValue(event.currentTarget.dataset.poiId)
      if (!poiId) return
      const items = this.data.items.map(item => (
        item.poiId === poiId ? { ...item, photoUrl: '' } : item
      ))
      const pickedItem = this.data.pickedItem?.poiId === poiId
        ? { ...this.data.pickedItem, photoUrl: '' }
        : undefined
      const diceFaces = this.data.diceFaces.some(face => face.poiId === poiId)
        ? this.data.diceFaces.map(face => (face.poiId === poiId ? { ...face, photoUrl: '' } : face))
        : undefined
      this.setData({
        items,
        ...(pickedItem ? { pickedItem } : {}),
        ...(diceFaces ? { diceFaces } : {}),
      })
    },
  })
}
