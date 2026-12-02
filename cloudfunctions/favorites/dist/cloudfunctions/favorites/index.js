"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.main = void 0;
exports.createFavoritesHandler = createFavoritesHandler;
const favorites_1 = require("../../src/domain/favorites");
const cloudbase_sdk_1 = require("../shared/cloudbase-sdk");
const repository_1 = require("./repository");
function createFavoritesHandler(deps) {
    return async (event) => {
        const openid = deps.getOpenId();
        if (!openid)
            throw new Error('UNAUTHENTICATED');
        if (event.action === 'list')
            return deps.repo.list(openid);
        if (event.action === 'listDetailed') {
            if (deps.repo.listDetailed)
                return deps.repo.listDetailed(openid);
            const legacy = await deps.repo.list(openid);
            return {
                entries: legacy.items.map(place => ({ place, meta: { status: 'want' } })),
                unresolved: legacy.unresolved,
            };
        }
        if (event.action === 'get') {
            const poiId = typeof event.poiId === 'string' ? event.poiId.trim() : '';
            if (!poiId)
                return { favorite: undefined };
            const favorite = deps.repo.get ? await deps.repo.get(openid, poiId) : undefined;
            return { favorite };
        }
        if (event.action === 'update') {
            const poiId = typeof event.poiId === 'string' ? event.poiId.trim() : '';
            if (!poiId || !deps.repo.update)
                throw new Error('FAVORITE_NOT_FOUND');
            const meta = await deps.repo.update(openid, poiId, event.patch ?? {});
            return { poiId, meta };
        }
        if (event.action === 'remove') {
            await deps.repo.remove(openid, event.poiId);
            return { removed: event.poiId };
        }
        const existingSet = await deps.repo.findExisting(openid, event.poiIds);
        const plan = (0, favorites_1.planFavoriteBatch)(event.poiIds, existingSet);
        const inserted = await deps.repo.insert(openid, plan.toCreate);
        return {
            created: inserted.created,
            existing: [...plan.existing, ...inserted.existing],
            duplicateSelections: plan.duplicateSelections,
            failed: inserted.failed,
        };
    };
}
const main = (event, context, injected) => {
    const cloudbase = (0, cloudbase_sdk_1.selectCloudBaseSdk)(injected);
    const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV });
    const database = app.database();
    const handler = createFavoritesHandler({
        getOpenId: () => (0, cloudbase_sdk_1.wxContextFromEnv)().OPENID ?? cloudbase.getCloudbaseContext(context).OPENID,
        repo: (0, repository_1.createCloudBaseFavoritesRepository)(database, poiIds => database.command.in(poiIds)),
    });
    return handler(event);
};
exports.main = main;
