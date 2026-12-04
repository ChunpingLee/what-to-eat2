"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RECOMMEND_SCENES = void 0;
exports.findRecommendScene = findRecommendScene;
exports.defaultSceneForHour = defaultSceneForHour;
exports.RECOMMEND_SCENES = [
    {
        id: 'quick_lunch',
        label: '工作餐快吃',
        emoji: '⚡',
        searchKeywords: '',
        typecodes: '050300|050100',
        preferenceKeywords: ['快餐', '简餐', '面', '盖浇饭', '粉', '工作餐快吃'],
        defaultTravelMode: 'walking',
        defaultMaxMinutes: 20,
    },
    {
        id: 'solo',
        label: '一人食',
        emoji: '🍜',
        searchKeywords: '',
        typecodes: '050300|050118|050100',
        preferenceKeywords: ['拉面', '米线', '轻食', '简餐', '面馆', '一人食'],
        defaultTravelMode: 'walking',
        defaultMaxMinutes: 20,
    },
    {
        id: 'treat',
        label: '下班犒劳',
        emoji: '🍲',
        searchKeywords: '',
        typecodes: '050117|050202|050102|050103|050118',
        preferenceKeywords: ['火锅', '烤肉', '烧烤', '日料', '日本料理', '川菜', '粤菜', '下班犒劳'],
    },
    {
        id: 'gathering',
        label: '朋友小聚',
        emoji: '🍻',
        searchKeywords: '',
        typecodes: '050117|050102|050108|050118|050100',
        preferenceKeywords: ['火锅', '烧烤', '川菜', '湘菜', '烤鱼', '朋友聚餐', '聚餐'],
    },
    {
        id: 'date',
        label: '约会氛围',
        emoji: '💑',
        searchKeywords: '',
        typecodes: '050201|050202|050211|050500|050103',
        preferenceKeywords: ['西餐', '日料', '日本料理', '牛扒', '粤菜', '咖啡', 'bistro', '约会'],
    },
    {
        id: 'late_night',
        label: '深夜食堂',
        emoji: '🍢',
        searchKeywords: '',
        typecodes: '050117|050118|050100|050300',
        preferenceKeywords: ['烧烤', '串串', '火锅', '小龙虾', '夜宵', '深夜食堂'],
    },
    {
        id: 'from_favorites',
        label: '从我想吃里挑',
        emoji: '⭐',
        searchKeywords: '',
        preferenceKeywords: [],
        fromFavorites: true,
    },
    {
        id: 'blind_box',
        label: '盲盒随便吃',
        emoji: '🎲',
        searchKeywords: '',
        typecodes: '050000',
        preferenceKeywords: [],
        useRestaurantTypecode: true,
    },
];
function findRecommendScene(id) {
    if (!id?.trim())
        return undefined;
    return exports.RECOMMEND_SCENES.find(scene => scene.id === id.trim());
}
function defaultSceneForHour(hour) {
    if (hour >= 11 && hour < 14)
        return 'quick_lunch';
    if (hour >= 17 && hour < 21)
        return 'treat';
    if (hour >= 21 || hour < 3)
        return 'late_night';
    return 'blind_box';
}
