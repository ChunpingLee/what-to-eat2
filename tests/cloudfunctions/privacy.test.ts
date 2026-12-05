import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createSharePayload, createSharePlaceHandler, main as shareMain } from '../../cloudfunctions/share-place/index'
import {
  PERSONAL_COLLECTIONS,
  PERSONAL_DATA_COLLECTIONS,
  createCloudBaseDeleteRepository,
  createDeleteHandler,
  main as deleteMain,
} from '../../cloudfunctions/delete-account/index'
import { createCloudBaseFavoritesRepository } from '../../cloudfunctions/favorites/repository'
import { publicPlaceDocumentId } from '../../cloudfunctions/shared/public-places'
import {
  buildPlaceDetailView,
  createPlaceDetailController,
  formatFloorLabel,
  parseShareOptions,
  sharePathFor,
} from '../../miniprogram/pages/place-detail/index'
import { createDeleteAccountAction } from '../../miniprogram/pages/settings/index'
import {
  SHARE_DETAIL_PATH_MAX_UTF8_BYTES,
  buildShareDetailPath,
} from '../../src/domain/share'

describe('private place sharing', () => {
  it('contains only the version and POI id in a share payload', () => {
    expect(createSharePayload({ poiId: 'p1', owner: 'u1', note: '私密备注' } as never)).toEqual({ v: 1, poiId: 'p1' })
  })

  it('resolves the shared POI from the public place repository', async () => {
    const publicPlace = {
      poiId: 'p1', name: '示例餐厅', address: '人民路 1 号',
      district: '黄浦区', businessArea: '南京路', alias: '老字号总店', floor: 'L3',
      location: { latitude: 31.23, longitude: 121.47 }, categories: ['餐饮服务', '中餐厅'],
      tags: ['红烧肉', '响油鳝丝'], highlightTags: ['老字号'],
      photos: ['https://store.is.autonavi.com/showpic/p1.jpg'],
      photoItems: [{ url: 'https://store.is.autonavi.com/showpic/p1.jpg', title: '门头' }],
      openingHours: '10:00-22:00', weeklyOpeningHours: '周一至周日 10:00-22:00',
      phone: '021-12345678',
      enrichment: {
        signatureDishes: ['招牌红烧肉'],
        flavorTags: ['浓油赤酱'],
        sceneTags: ['聚餐'],
        oneLiner: '经典本帮菜',
        enrichedAt: '2026-12-01T00:00:00.000Z',
      },
    }
    const repo = {
      findPublicByPoiId: vi.fn().mockResolvedValue({
        ...publicPlace,
        photos: ['http://store.is.autonavi.com/showpic/p1.jpg'],
        photoItems: [{ url: 'http://store.is.autonavi.com/showpic/p1.jpg', title: '门头' }],
        owner: 'u1',
        note: '私密备注',
        verdict: 'avoid',
        recommendedDishes: ['私密菜'],
        tencentPoiId: 'tx-1',
        fusedAt: '2026-12-01T00:00:00.000Z',
        detailRefreshedAt: '2026-12-05T00:00:00.000Z',
        _openid: 'u1',
      }),
    }
    const handler = createSharePlaceHandler({ repo })

    await expect(handler({ v: 1, poiId: 'p1', owner: 'attacker', note: '不应读取' } as never))
      .resolves.toEqual({ place: publicPlace })
    expect(repo.findPublicByPoiId).toHaveBeenCalledWith('p1')
  })

  it('rejects malformed share parameters before querying places', async () => {
    const repo = { findPublicByPoiId: vi.fn() }
    const handler = createSharePlaceHandler({ repo })

    await expect(handler({ v: 2, poiId: 'p1' } as never)).rejects.toThrow('INVALID_SHARE_PAYLOAD')
    await expect(handler({ v: 1, poiId: '' })).rejects.toThrow('INVALID_SHARE_PAYLOAD')
    expect(repo.findPublicByPoiId).not.toHaveBeenCalled()
  })

  it('runs the production resolver against only the places collection', async () => {
    const where = vi.fn().mockReturnThis()
    const limit = vi.fn().mockReturnThis()
    const place = {
      poiId: 'p1', name: '公开餐厅',
      location: { latitude: 31.23, longitude: 121.47 },
    }
    const get = vi.fn().mockResolvedValue({ data: [place] })
    const doc = vi.fn().mockReturnValue({ get })
    const database = { collection: vi.fn().mockReturnValue({ doc, where, limit, get }) }
    const sdk = { SYMBOL_CURRENT_ENV: Symbol('current'), init: vi.fn().mockReturnValue({ database: () => database }) }

    await expect(shareMain({ v: 1, poiId: 'p1' }, {}, sdk as never)).resolves.toEqual({ place })
    expect(database.collection).toHaveBeenCalledTimes(1)
    expect(database.collection).toHaveBeenCalledWith('places')
    expect(doc).toHaveBeenCalledWith(publicPlaceDocumentId('p1'))
    expect(where).not.toHaveBeenCalled()
  })
})

describe('share receiver and account settings', () => {
  it('builds a detail share path containing only version and encoded POI id', () => {
    const poiId = 'poi/1 ?%&#'
    const expected = '/pages/place-detail/index?v=1&poiId=poi%2F1%20%3F%25%26%23'
    expect(sharePathFor(poiId)).toBe(expected)
    expect(buildShareDetailPath(poiId)).toBe(expected)
    expect(parseShareOptions({ v: '1', poiId: 'poi%2F1%20%3F%25%26%23', owner: 'victim', note: '私密' }))
      .toEqual({ v: 1, poiId })
  })

  it('rejects a raw-valid POI id when its encoded UTF-8 share path exceeds the stable limit', () => {
    expect(SHARE_DETAIL_PATH_MAX_UTF8_BYTES).toBe(512)
    const longChinesePoiId = '店'.repeat(80)

    expect(() => buildShareDetailPath(longChinesePoiId)).toThrow('INVALID_SHARE_PAYLOAD')
    expect(() => createSharePayload({ poiId: longChinesePoiId })).toThrow('INVALID_SHARE_PAYLOAD')
  })

  it('re-resolves the public POI and adds it only after the receiver taps favorite', async () => {
    const place = {
      poiId: 'p1', name: '公开餐厅', address: '人民路 1 号',
      location: { latitude: 31.23, longitude: 121.47 }, categories: ['餐饮'],
    }
    const api = {
      resolveSharedPlace: vi.fn().mockResolvedValue(place),
      addFavoriteBatch: vi.fn().mockResolvedValue({
        created: ['p1'], existing: [], duplicateSelections: [], failed: [],
      }),
    }
    const controller = createPlaceDetailController(api)

    await expect(controller.load({ v: 1, poiId: 'p1' })).resolves.toEqual(place)
    expect(api.addFavoriteBatch).not.toHaveBeenCalled()
    await expect(controller.addFavorite()).resolves.toMatchObject({ created: ['p1'] })
    expect(api.addFavoriteBatch).toHaveBeenCalledWith(['p1'])
  })

  it('preserves enrichment when enrichPlace resolves before fusePlace', async () => {
    const place = {
      poiId: 'p1',
      name: 'Shared Noodle House',
      location: { latitude: 31.23, longitude: 121.47 },
    }
    const enrichment = {
      signatureDishes: ['招牌红汤面'],
      flavorTags: ['鲜香'],
      sceneTags: ['一人食'],
      oneLiner: '手工现拉面配浓厚牛骨汤',
      enrichedAt: '2026-12-04T00:00:00.000Z',
    }
    const api = {
      resolveSharedPlace: vi.fn().mockResolvedValue(place),
      addFavoriteBatch: vi.fn(),
      enrichPublicPlaces: vi.fn().mockResolvedValue([{ ...place, enrichment }]),
      fusePublicPlace: vi.fn().mockResolvedValue({ ...place, phone: '021-55556666' }),
    }
    const controller = createPlaceDetailController(api)

    await controller.load({ v: 1, poiId: 'p1' })
    const enriched = await controller.enrichPlace()
    expect(enriched?.enrichment).toEqual(enrichment)

    const fused = await controller.fusePlace()
    expect(fused?.phone).toBe('021-55556666')
    expect(fused?.enrichment).toEqual(enrichment)
  })

  it('does not delete account data when the second confirmation is cancelled', async () => {
    const deleteAccount = vi.fn()
    const action = createDeleteAccountAction({
      confirm: vi.fn().mockResolvedValue(false), deleteAccount, relaunch: vi.fn(),
    })

    await expect(action()).resolves.toEqual({ deleted: false })
    expect(deleteAccount).not.toHaveBeenCalled()
  })

  it('deletes and clears local navigation only after explicit confirmation', async () => {
    const deleteAccount = vi.fn().mockResolvedValue({ deleted: { favorites: 2 } })
    const relaunch = vi.fn()
    const action = createDeleteAccountAction({
      confirm: vi.fn().mockResolvedValue(true), deleteAccount, relaunch,
    })

    await expect(action()).resolves.toEqual({ deleted: true })
    expect(deleteAccount).toHaveBeenCalledTimes(1)
    expect(relaunch).toHaveBeenCalledWith('/pages/home/index')
  })

  it('registers detail and settings pages with share, navigation, favorite and deletion controls', () => {
    const app = JSON.parse(readFileSync(resolve(process.cwd(), 'miniprogram/app.json'), 'utf8')) as { pages: string[] }
    const detail = readFileSync(resolve(process.cwd(), 'miniprogram/pages/place-detail/index.wxml'), 'utf8')
    const settings = readFileSync(resolve(process.cwd(), 'miniprogram/pages/settings/index.wxml'), 'utf8')

    expect(app.pages).toEqual(expect.arrayContaining(['pages/place-detail/index', 'pages/settings/index']))
    expect(detail).toContain('open-type="share"')
    expect(detail).toContain('bindtap="onOpenLocation"')
    expect(detail).toContain('bindtap="onAddFavorite"')
    expect(detail).toContain('bindtap="onPreviewPhoto"')
    expect(detail).toContain('bindtap="onCopyAddress"')
    expect(detail).toContain('bindtap="onToggleWeeklyHours"')
    expect(detail).toContain('detail-map')
    expect(detail).toContain('amapDishes')
    expect(settings).toContain('bindtap="onDeleteAccount"')
  })

  it('builds detail view models with legacy comma tags, deduplicated dishes, floors, phones and weekly hours', () => {
    expect(formatFloorLabel('3')).toBe('L3 层')
    expect(formatFloorLabel('-1')).toBe('B1 层')
    expect(formatFloorLabel('L2')).toBe('L2 层')
    expect(formatFloorLabel('3楼')).toBe('3楼')

    const view = buildPlaceDetailView({
      poiId: 'p1',
      name: '蜀香馆',
      location: { latitude: 31.23, longitude: 121.47 },
      district: '朝阳区',
      businessArea: '望京',
      floor: '3',
      categories: ['餐饮服务', '中餐厅', '川菜'],
      tags: ['川菜,毛血旺,嫩牛肉', '水煮鱼'],
      highlightTags: ['老字号', '嫩牛肉'],
      openingHours: '11:00-22:00',
      weeklyOpeningHours: '周一至周日 11:00-22:00',
      phone: '010-12345678;010-87654321 010-12345678',
      photos: ['http://store.is.autonavi.com/showpic/a.jpg', 'https://store.is.autonavi.com/showpic/b.jpg'],
      photoItems: [{ url: 'http://store.is.autonavi.com/showpic/a.jpg', title: '环境图' }],
      enrichment: {
        signatureDishes: ['毛血旺', '辣子鸡'],
        flavorTags: ['麻辣鲜香'],
        sceneTags: ['朋友聚餐'],
        oneLiner: '地道川菜小馆',
        enrichedAt: '2026-12-01T00:00:00.000Z',
      },
    })

    expect(view.locationBadge).toBe('朝阳区 · 望京')
    expect(view.floorBadge).toBe('L3 层')
    expect(view.cleanCategories).toEqual(['中餐厅', '川菜'])
    expect(view.amapDishes).toEqual(['毛血旺', '嫩牛肉', '水煮鱼'])
    expect(view.aiDishes).toEqual(['辣子鸡'])
    expect(view.featureTags).toEqual(['老字号', '麻辣鲜香', '朋友聚餐'])
    expect(view.hasHighlightSection).toBe(true)
    expect(view.showWeeklyToggle).toBe(true)
    expect(view.phoneList).toEqual(['010-12345678', '010-87654321'])
    expect(view.photoSlides).toEqual([
      { url: 'https://store.is.autonavi.com/showpic/a.jpg', title: '环境图' },
      { url: 'https://store.is.autonavi.com/showpic/b.jpg', title: '' },
    ])
    expect(view.mapMarkers[0].callout.content).toBe('蜀香馆（L3 层）')
  })

  it('keeps the internal privacy inventory out of WeChat platform configuration', () => {
    expect(existsSync(resolve(process.cwd(), 'miniprogram/privacy.json'))).toBe(false)
    const inventory = JSON.parse(readFileSync(resolve(process.cwd(), 'docs/privacy-data-inventory.json'), 'utf8')) as {
      classification?: string
      platformDeclarationComplete?: boolean
      dataPractices?: Array<{ data?: string }>
    }
    expect(inventory.classification).toBe('INTERNAL_DATA_INVENTORY_NOT_WECHAT_CONFIGURATION')
    expect(inventory.platformDeclarationComplete).toBe(false)
    expect(inventory.dataPractices?.map(item => item.data)).toEqual(['位置', '收藏', '导入链接', '推荐反馈'])
    const app = JSON.parse(readFileSync(resolve(process.cwd(), 'miniprogram/app.json'), 'utf8')) as {
      requiredPrivateInfos?: string[]
    }
    expect(app.requiredPrivateInfos).toEqual(['getLocation', 'chooseLocation'])
  })
})

describe('account deletion', () => {
  it('deletes only personal collections owned by the trusted context', async () => {
    const repo = {
      beginDeletion: vi.fn().mockResolvedValue(undefined),
      deleteOwned: vi.fn().mockResolvedValue({ deleted: {} }),
      finishDeletion: vi.fn().mockResolvedValue(undefined),
    }
    const handler = createDeleteHandler({ getOpenId: () => 'u1', repo })

    await handler({ owner: 'victim' } as never)

    expect(repo.beginDeletion).toHaveBeenCalledWith('u1')
    expect(repo.deleteOwned).toHaveBeenCalledWith('u1', ['favorites', 'imports', 'recommendation_events'])
    expect(repo.finishDeletion).toHaveBeenCalledWith('u1')
    expect(PERSONAL_COLLECTIONS).not.toContain('places')
    expect(PERSONAL_DATA_COLLECTIONS).not.toContain('users')
  })

  it('refuses deletion without a trusted OpenID', async () => {
    const repo = { beginDeletion: vi.fn(), deleteOwned: vi.fn(), finishDeletion: vi.fn() }
    const handler = createDeleteHandler({ getOpenId: () => undefined, repo })

    await expect(handler()).rejects.toThrow('UNAUTHENTICATED')
    expect(repo.deleteOwned).not.toHaveBeenCalled()
  })

  it('paginates beyond one database query limit', async () => {
    const records = Array.from({ length: 205 }, (_, index) => ({ _id: `f${index}`, _openid: 'u1' }))
    const get = vi.fn(async () => ({ data: records.filter(record => record._openid === 'u1').slice(0, 100) }))
    const remove = vi.fn(async (id: string) => {
      const record = records.find(item => item._id === id)
      if (record) record._openid = 'deleted'
    })
    const database = fakeDeleteDatabase(get, remove)
    const repo = createCloudBaseDeleteRepository(database as never, { pageSize: 100, deleteConcurrency: 10 })

    await expect(repo.deleteOwned('u1', ['favorites'])).resolves.toEqual({ deleted: { favorites: 205 } })
    expect(get).toHaveBeenCalledTimes(4)
    expect(remove).toHaveBeenCalledTimes(205)
  })

  it('is safe to retry after a partially failed page', async () => {
    const records = [
      { _id: 'a', _openid: 'u1' },
      { _id: 'b', _openid: 'u1' },
      { _id: 'other', _openid: 'u2' },
    ]
    let failB = true
    const get = vi.fn(async () => ({ data: records.filter(record => record._openid === 'u1').slice(0, 100) }))
    const remove = vi.fn(async (id: string) => {
      if (id === 'b' && failB) throw new Error('temporary failure')
      const record = records.find(item => item._id === id)
      if (record) record._openid = 'deleted'
    })
    const repo = createCloudBaseDeleteRepository(fakeDeleteDatabase(get, remove) as never)

    await expect(repo.deleteOwned('u1', ['favorites', 'imports'])).rejects.toMatchObject({
      code: 'DELETE_ACCOUNT_PARTIAL_FAILURE', collection: 'favorites', failedIds: ['b'],
    })
    expect(records.find(record => record._id === 'a')?._openid).toBe('deleted')
    expect(records.find(record => record._id === 'other')?._openid).toBe('u2')

    failB = false
    await expect(repo.deleteOwned('u1', ['favorites', 'imports'])).resolves.toEqual({
      deleted: { favorites: 1, imports: 0 },
    })
  })

  it('locks writes before sweeping, rejects a write after the final empty page, and allows an explicit new account later', async () => {
    const database = accountLifecycleDatabase()
    const favorites = createCloudBaseFavoritesRepository(database as never, ids => ({ $in: ids }))
    const deletion = createCloudBaseDeleteRepository(database as never)
    await expect(favorites.insert('u1', ['before-delete'])).resolves.toMatchObject({ created: ['before-delete'] })

    await deletion.beginDeletion('u1')
    await deletion.deleteOwned('u1', PERSONAL_DATA_COLLECTIONS)
    await expect(favorites.insert('u1', ['after-empty-page'])).rejects.toMatchObject({ code: 'ACCOUNT_DELETING' })
    await deletion.finishDeletion('u1')

    expect(database.ownerRecords('u1')).toEqual([])
    await expect(favorites.insert('u1', ['new-account-favorite'])).resolves.toMatchObject({
      created: ['new-account-favorite'],
    })
    expect(database.ownerRecords('u1')).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'active' }),
      expect.objectContaining({ poiId: 'new-account-favorite' }),
    ]))
  })

  it('uses CloudBase context in the production entrypoint', async () => {
    const get = vi.fn().mockResolvedValue({ data: [] })
    const database = fakeDeleteDatabase(get, vi.fn())
    const sdk = {
      SYMBOL_CURRENT_ENV: Symbol('current'),
      init: vi.fn().mockReturnValue({ database: () => database }),
      getCloudbaseContext: vi.fn().mockReturnValue({ OPENID: 'context-user' }),
    }

    await expect(deleteMain({ owner: 'attacker' } as never, { requestId: 'r1' }, sdk as never)).resolves.toEqual({
      deleted: { favorites: 0, imports: 0, recommendation_events: 0, users: 0 },
    })
    expect(sdk.getCloudbaseContext).toHaveBeenCalledWith({ requestId: 'r1' })
    expect(database.collection).not.toHaveBeenCalledWith('places')
  })

  it('ships deployable CommonJS entrypoints for both cloud functions', () => {
    for (const name of ['share-place', 'delete-account']) {
      const packageRoot = resolve(process.cwd(), 'cloudfunctions', name)
      const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as { main: string }
      const entry = resolve(packageRoot, manifest.main)
      expect(existsSync(entry)).toBe(true)
      expect(require(entry).main).toBeTypeOf('function')
    }
  })
})

function fakeDeleteDatabase(
  get: () => Promise<{ data: Array<{ _id: string }> }>,
  remove: (id: string) => Promise<void>,
) {
  return {
    runTransaction: async (callback: (transaction: unknown) => Promise<unknown>) => callback({
      collection: () => ({
        doc: () => ({ get: async () => ({ data: [] }), set: async () => undefined, remove: async () => undefined }),
      }),
    }),
    collection: vi.fn((name: string) => ({
      where: vi.fn((query: Record<string, unknown>) => ({
        limit: vi.fn(() => ({ get })),
      })),
      doc: vi.fn((id: string) => ({ remove: () => remove(id) })),
      name,
    })),
  }
}

function accountLifecycleDatabase() {
  const names = ['favorites', 'imports', 'recommendation_events', 'users', 'places'] as const
  const records = Object.fromEntries(names.map(name => [name, new Map<string, Record<string, unknown>>()])) as
    Record<typeof names[number], Map<string, Record<string, unknown>>>
  let queue: Promise<unknown> = Promise.resolve()
  const doc = (name: typeof names[number], id: string) => ({
    get: async () => ({ data: records[name].get(id) }),
    set: async (body: Record<string, unknown>) => {
      if (Object.prototype.hasOwnProperty.call(body, '_id')) {
        throw { code: 'INVALID_PARAM', message: '不能更新_id的值' }
      }
      records[name].set(id, { ...body, _id: id })
    },
    remove: async () => { records[name].delete(id) },
  })
  return {
    runTransaction<T>(callback: (transaction: { collection(name: typeof names[number]): { doc(id: string): ReturnType<typeof doc> } }) => Promise<T>) {
      const operation = queue.then(() => callback({ collection: name => ({ doc: id => doc(name, id) }) }))
      queue = operation.then(() => undefined, () => undefined)
      return operation
    },
    collection(name: typeof names[number]) {
      return {
        doc: (id: string) => doc(name, id),
        where(query: Record<string, unknown>) {
          const values = () => [...records[name].values()].filter(record => {
            const inValues = typeof query.poiId === 'object' && query.poiId !== null && '$in' in query.poiId
              ? (query.poiId as { $in: string[] }).$in : undefined
            return (!query._openid || record._openid === query._openid)
              && (!query.poiId || inValues?.includes(record.poiId as string) || record.poiId === query.poiId)
          })
          return {
            get: async () => ({ data: values() }),
            limit: (count: number) => ({ get: async () => ({ data: values().slice(0, count) }) }),
          }
        },
      }
    },
    ownerRecords(openid: string) {
      return names.flatMap(name => [...records[name].values()].filter(record => record._openid === openid))
    },
  }
}
