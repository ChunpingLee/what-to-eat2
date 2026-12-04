import {
  sortNearbyFavoriteEntries,
  type FavoriteEntry,
  type FavoriteFilter,
  type FavoriteMeta,
  type NearbyFavoriteEntry,
  type Place,
} from '../../shared/favorites'
import { distanceMeters } from '../../shared/geo'
import type { GeoPoint } from '../../shared/types'
import { buildShareDetailPath } from '../../shared/share'

export type HomeFavorite = NearbyFavoriteEntry & {
  poiId: string
  detailPath: string
  emoji: string
  photoUrl?: string
  distanceLabel: string
  statusLabel: string
  verdictBadge: string
  dishesPreview: string
  notePreview: string
}

export interface HomeCounts {
  all: number
  want: number
  visited: number
  love: number
  avoid: number
}

export interface HomeMapMarker {
  id: number
  latitude: number
  longitude: number
  title: string
  width: number
  height: number
  callout: {
    content: string
    color: string
    fontSize: number
    borderRadius: number
    bgColor: string
    padding: number
    display: 'BYCLICK' | 'ALWAYS'
  }
}

const EMOJI_RULES: Array<{ pattern: RegExp; emoji: string }> = [
  { pattern: /火锅|打边炉|豆捞/, emoji: '🍲' },
  { pattern: /烧烤|烤串|串串|烤肉|烤鱼/, emoji: '🍢' },
  { pattern: /川菜|湘菜|辣|麻辣|江湖菜/, emoji: '🌶️' },
  { pattern: /日本菜|日料|寿司|刺身|居酒屋|匠|鮨/, emoji: '🍣' },
  { pattern: /咖啡|cafe|café/i, emoji: '☕' },
  { pattern: /面|拉面|米线|粉/, emoji: '🍜' },
  { pattern: /茶|奶茶|饮品|柠檬/, emoji: '🧋' },
  { pattern: /粤菜|早茶|点心|烧腊|潮汕/, emoji: '🥟' },
  { pattern: /披萨|汉堡|意面|西餐|bistro|bistrot/i, emoji: '🍕' },
  { pattern: /甜品|蛋糕|烘焙|面包|甜点/, emoji: '🍰' },
]

export function categoryEmoji(place: Place): string {
  const text = [place.name, ...(place.categories ?? []), ...(place.tags ?? [])].join(' ')
  for (const rule of EMOJI_RULES) {
    if (rule.pattern.test(text)) return rule.emoji
  }
  return '🍽️'
}

export const HOME_RADIUS_OPTIONS = [0, 1_000, 3_000, 5_000, 10_000] as const

export function formatHomeRadiusLabel(radiusMeters: number): string {
  if (radiusMeters <= 0) return '全部范围'
  return `${radiusMeters / 1_000}km内`
}

export function cycleHomeRadius(currentMeters: number): number {
  const idx = HOME_RADIUS_OPTIONS.indexOf(currentMeters as (typeof HOME_RADIUS_OPTIONS)[number])
  if (idx < 0) return HOME_RADIUS_OPTIONS[0]
  return HOME_RADIUS_OPTIONS[(idx + 1) % HOME_RADIUS_OPTIONS.length]
}

export function formatDistanceLabel(meters: number): string {
  if (meters < 1_000) return `${Math.round(meters)} 米`
  const km = meters / 1_000
  return km >= 10 ? `${Math.round(km)} 公里` : `${km.toFixed(1).replace(/\.0$/, '')} 公里`
}

/** 将历史缓存或第三方返回中的 http 图片地址规范为 https，避免真机拦截空白。 */
export function normalizePhotoUrl(url: string): string {
  const clean = url.trim()
  return clean ? clean.replace(/^http:\/\//i, 'https://') : ''
}

function metaStatusLabel(meta: FavoriteMeta): string {
  if (meta.verdict === 'love') return '红榜还想吃'
  if (meta.verdict === 'avoid') return '已标记避雷'
  if (meta.verdict === 'ok') return '吃过一般'
  return meta.status === 'visited' ? '已打卡' : '想去吃'
}

function metaVerdictBadge(meta: FavoriteMeta): string {
  if (meta.verdict === 'love') return '红榜'
  if (meta.verdict === 'avoid') return '避雷'
  if (meta.verdict === 'ok') return '一般'
  return meta.status === 'visited' ? '吃过' : '想吃'
}

const EMPTY_COUNTS: HomeCounts = { all: 0, want: 0, visited: 0, love: 0, avoid: 0 }

function computeCounts(entries: FavoriteEntry[], center: GeoPoint, range: number): HomeCounts {
  const counts: HomeCounts = { ...EMPTY_COUNTS }
  for (const entry of entries) {
    if (distanceMeters(center, entry.place.location) > range) continue
    counts.all += 1
    if (entry.meta.status === 'visited') counts.visited += 1
    else counts.want += 1
    if (entry.meta.verdict === 'love') counts.love += 1
    if (entry.meta.verdict === 'avoid') counts.avoid += 1
  }
  return counts
}

function buildMarkers(items: HomeFavorite[]): HomeMapMarker[] {
  return items.map((item, index) => ({
    id: index,
    latitude: item.place.location.latitude,
    longitude: item.place.location.longitude,
    title: item.place.name,
    width: 32,
    height: 32,
    callout: {
      content: `${item.place.name} · ${item.distanceLabel}`,
      color: '#3D2B22',
      fontSize: 12,
      borderRadius: 12,
      bgColor: '#FFFFFF',
      padding: 6,
      display: index === 0 ? 'ALWAYS' : 'BYCLICK',
    },
  }))
}

export type HomeState =
  | { status: 'ready'; items: HomeFavorite[]; counts: HomeCounts; markers: HomeMapMarker[]; showRecommend: true }
  | { status: 'empty'; items: []; counts: HomeCounts; markers: []; showRecommend: true }
  | { status: 'error'; items: HomeFavorite[]; counts: HomeCounts; markers: HomeMapMarker[]; showRecommend: true; errorMessage: string }

export interface FavoritesApi {
  listFavorites?(): Promise<Place[]>
  listFavoriteEntries?(): Promise<FavoriteEntry[]>
}

export function createHomeController(api: FavoritesApi) {
  let lastSuccessfulItems: HomeFavorite[] = []
  let lastSuccessfulCounts: HomeCounts = { ...EMPTY_COUNTS }
  let lastSuccessfulMarkers: HomeMapMarker[] = []

  const fetchEntries = async (): Promise<FavoriteEntry[]> => {
    if (api.listFavoriteEntries) return api.listFavoriteEntries()
    if (api.listFavorites) {
      const places = await api.listFavorites()
      return places.map(place => ({ place, meta: { status: 'want' } }))
    }
    return []
  }

  return {
    async load(center: GeoPoint, radiusMeters: number, filter: FavoriteFilter = 'all'): Promise<HomeState> {
      try {
        // radiusMeters <= 0 表示「全部」：不做距离过滤，仍按距离升序。
        const range = radiusMeters > 0 ? radiusMeters : Number.POSITIVE_INFINITY
        const entries = await fetchEntries()
        const counts = computeCounts(entries, center, range)
        const items = sortNearbyFavoriteEntries(entries, center, range, filter)
          .map(item => {
            const rawPhoto = item.place.photos?.find(url => typeof url === 'string' && url.trim().length > 0)
            const photoUrl = rawPhoto ? normalizePhotoUrl(rawPhoto) : undefined
            return {
              ...item,
              poiId: item.place.poiId,
              detailPath: buildShareDetailPath(item.place.poiId),
              emoji: categoryEmoji(item.place),
              ...(photoUrl ? { photoUrl } : {}),
              distanceLabel: formatDistanceLabel(item.distanceMeters),
              statusLabel: metaStatusLabel(item.meta),
              verdictBadge: metaVerdictBadge(item.meta),
              dishesPreview: item.meta.recommendedDishes?.slice(0, 3).join(' · ') ?? '',
              notePreview: item.meta.note ?? '',
            }
          })
        const markers = buildMarkers(items)
        lastSuccessfulItems = items
        lastSuccessfulCounts = counts
        lastSuccessfulMarkers = markers
        return items.length
          ? { status: 'ready', items, counts, markers, showRecommend: true }
          : { status: 'empty', items: [], counts, markers: [], showRecommend: true }
      } catch (error) {
        return {
          status: 'error',
          items: lastSuccessfulItems,
          counts: lastSuccessfulCounts,
          markers: lastSuccessfulMarkers,
          showRecommend: true,
          errorMessage: error instanceof Error ? error.message : '加载失败',
        }
      }
    },
  }
}
