import labelPacks from '@/data/handbook/locales/living.json';
import { resolveHandbookPackLocale, type HandbookPackLocale } from '@/catalog/gameNames';

const handbookLabels: Record<HandbookPackLocale, Readonly<Record<string, string>>> = labelPacks.labels;

// Only market tags missing from the generated furniture and clothing packs.
const marketLabels: Record<string, Record<HandbookPackLocale, string>> = {
  家具: { en: "Furniture", 'zh-TW': "家具", ja: "家具", ko: "가구", vi: "Nội thất" },
  服饰: { en: "Clothing", 'zh-TW': "服飾", ja: "服飾", ko: "의류", vi: "Trang phục" },
  杂货: { en: "Sundries", 'zh-TW': "雜貨", ja: "雑貨", ko: "잡화", vi: "Tạp hóa" },
  种子: { en: "Seeds", 'zh-TW': "種子", ja: "種", ko: "씨앗", vi: "Hạt giống" },
  材料: { en: "Materials", 'zh-TW': "材料", ja: "素材", ko: "재료", vi: "Nguyên liệu" },
  菜品: { en: "Dishes", 'zh-TW': "菜品", ja: "料理", ko: "요리", vi: "Món ăn" },
  食物: { en: "Food", 'zh-TW': "食物", ja: "食べ物", ko: "음식", vi: "Thực phẩm" },
  图纸: { en: "Blueprints", 'zh-TW': "圖紙", ja: "設計図", ko: "도면", vi: "Bản vẽ" },
  围栏: { en: "Fences", 'zh-TW': "圍欄", ja: "フェンス", ko: "울타리", vi: "Hàng rào" },
  起居: { en: "Living", 'zh-TW': "起居", ja: "リビング", ko: "생활 가구", vi: "Sinh hoạt" },
  功能家具: { en: "Functional", 'zh-TW': "功能家具", ja: "機能家具", ko: "기능 가구", vi: "Nội thất chức năng" },
  户外布设: { en: "Outdoor", 'zh-TW': "戶外布設", ja: "屋外設置", ko: "야외 배치", vi: "Bố trí ngoài trời" },
  装饰物: { en: "Decor", 'zh-TW': "裝飾物", ja: "装飾品", ko: "장식품", vi: "Đồ trang trí" },
  饰品: { en: "Accessories", 'zh-TW': "飾品", ja: "アクセサリー", ko: "액세서리", vi: "Phụ kiện" },
  任务物品: { en: "Quest items", 'zh-TW': "任務物品", ja: "任務アイテム", ko: "퀘스트 아이템", vi: "Vật phẩm nhiệm vụ" },
  作物种子: { en: "Crop seeds", 'zh-TW': "作物種子", ja: "作物の種", ko: "작물 씨앗", vi: "Hạt giống cây trồng" },
  植物种子: { en: "Plant seeds", 'zh-TW': "植物種子", ja: "植物の種", ko: "식물 씨앗", vi: "Hạt giống thực vật" },
  眉毛: { en: "Eyebrows", 'zh-TW': "眉毛", ja: "眉毛", ko: "눈썹", vi: "Lông mày" },
  花种子: { en: "Flower seeds", 'zh-TW': "花種子", ja: "花の種", ko: "꽃씨", vi: "Hạt giống hoa" },
  T恤: { en: "T-shirts", 'zh-TW': "T恤", ja: "Tシャツ", ko: "티셔츠", vi: "Áo thun" },
  中长裤: { en: "Cropped pants", 'zh-TW': "中長褲", ja: "クロップドパンツ", ko: "7부 바지", vi: "Quần lửng" },
  凉鞋: { en: "Sandals", 'zh-TW': "涼鞋", ja: "サンダル", ko: "샌들", vi: "Dép xăng đan" },
  制作台: { en: "Workbenches", 'zh-TW': "製作台", ja: "作業台", ko: "제작대", vi: "Bàn chế tạo" },
  卫衣: { en: "Sweatshirts", 'zh-TW': "衛衣", ja: "スウェット", ko: "맨투맨", vi: "Áo nỉ" },
  嘴鼻部饰品: { en: "Mouth & nose accessories", 'zh-TW': "嘴鼻部飾品", ja: "口元・鼻のアクセサリー", ko: "입과 코 장식", vi: "Phụ kiện miệng và mũi" },
  外套: { en: "Jackets", 'zh-TW': "外套", ja: "アウター", ko: "아우터", vi: "Áo khoác" },
  头盔: { en: "Helmets", 'zh-TW': "頭盔", ja: "ヘルメット", ko: "헬멧", vi: "Mũ bảo hiểm" },
  布鞋: { en: "Canvas shoes", 'zh-TW': "布鞋", ja: "布靴", ko: "천 신발", vi: "Giày vải" },
  帽子: { en: "Hats", 'zh-TW': "帽子", ja: "帽子", ko: "모자", vi: "Mũ" },
  手套: { en: "Gloves", 'zh-TW': "手套", ja: "手袋", ko: "장갑", vi: "Găng tay" },
  拖鞋: { en: "Slippers", 'zh-TW': "拖鞋", ja: "スリッパ", ko: "슬리퍼", vi: "Dép lê" },
  染色剂: { en: "Dyes", 'zh-TW': "染色劑", ja: "染料", ko: "염색제", vi: "Thuốc nhuộm" },
  毛衣: { en: "Sweaters", 'zh-TW': "毛衣", ja: "セーター", ko: "스웨터", vi: "Áo len" },
  皮鞋: { en: "Leather shoes", 'zh-TW': "皮鞋", ja: "革靴", ko: "구두", vi: "Giày da" },
  眼饰: { en: "Eyewear", 'zh-TW': "眼飾", ja: "アイウェア", ko: "눈 장식", vi: "Phụ kiện mắt" },
  短发: { en: "Short hair", 'zh-TW': "短髮", ja: "ショートヘア", ko: "단발머리", vi: "Tóc ngắn" },
  短袜: { en: "Short socks", 'zh-TW': "短襪", ja: "ショートソックス", ko: "짧은 양말", vi: "Tất ngắn" },
  短裙: { en: "Short skirts", 'zh-TW': "短裙", ja: "ミニスカート", ko: "짧은 치마", vi: "Váy ngắn" },
  短裤: { en: "Shorts", 'zh-TW': "短褲", ja: "ショートパンツ", ko: "반바지", vi: "Quần ngắn" },
  礼包: { en: "Gift packs", 'zh-TW': "禮包", ja: "ギフトパック", ko: "선물 팩", vi: "Gói quà" },
  衬衫: { en: "Shirts", 'zh-TW': "襯衫", ja: "シャツ", ko: "셔츠", vi: "Áo sơ mi" },
  运动鞋: { en: "Sneakers", 'zh-TW': "運動鞋", ja: "スニーカー", ko: "운동화", vi: "Giày thể thao" },
  连体裤: { en: "Jumpsuits", 'zh-TW': "連身褲", ja: "つなぎ", ko: "점프슈트", vi: "Đồ liền quần" },
  连衣裙: { en: "Dresses", 'zh-TW': "連身裙", ja: "ワンピース", ko: "원피스", vi: "Đầm" },
  连裤袜: { en: "Tights", 'zh-TW': "連褲襪", ja: "タイツ", ko: "스타킹", vi: "Quần tất" },
  长发: { en: "Long hair", 'zh-TW': "長髮", ja: "ロングヘア", ko: "긴 머리", vi: "Tóc dài" },
  长袜: { en: "Long socks", 'zh-TW': "長襪", ja: "ロングソックス", ko: "긴 양말", vi: "Tất dài" },
  长裙: { en: "Long skirts", 'zh-TW': "長裙", ja: "ロングスカート", ko: "긴 치마", vi: "Váy dài" },
  长裤: { en: "Pants", 'zh-TW': "長褲", ja: "ロングパンツ", ko: "긴바지", vi: "Quần dài" },
  靴子: { en: "Boots", 'zh-TW': "靴子", ja: "ブーツ", ko: "부츠", vi: "Bốt" },
  奇迹: { en: "Miracle", 'zh-TW': "奇蹟", ja: "奇跡", ko: "기적", vi: "Kỳ Tích" },
};

const marketAliases: Record<string, string> = { 头发: '发型', 纸制: '纸质', 头饰: '头部饰品' };

export function livingLabel(text: string, language: string): string {
  const locale = resolveHandbookPackLocale(language);
  if (!locale || !Object.prototype.hasOwnProperty.call(handbookLabels[locale], text)) return text;
  return handbookLabels[locale][text];
}

/** Keep canonical tags for filters and persistence. Unknown server values pass through. */
export function catalogTagLabel(tag: string, language: string): string {
  const locale = resolveHandbookPackLocale(language);
  if (!locale) return tag;
  const key = Object.prototype.hasOwnProperty.call(marketAliases, tag) ? marketAliases[tag] : tag;
  if (Object.prototype.hasOwnProperty.call(handbookLabels[locale], key)) return handbookLabels[locale][key];
  return Object.prototype.hasOwnProperty.call(marketLabels, tag) ? marketLabels[tag][locale] : tag;
}
