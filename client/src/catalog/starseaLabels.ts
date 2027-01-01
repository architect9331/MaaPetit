import { handbookName, isVietnameseLanguage, localizedItemName } from '@/catalog/gameNames';

type GalaxyLocale = 'zh-TW' | 'en' | 'ja' | 'ko' | 'vi';

const GALAXY_INFO: Readonly<Record<GalaxyLocale, Readonly<Record<string, { landform: string; tree: string; desc: string }>>>> = {
  'zh-TW': {
    hexia: {
      landform: '綠色平原',
      tree: '李子',
      desc: '星海間難以找尋的一抹清新之綠，繪成了「禾夏」。清風拂過禾夏肥沃的土壤，晨間清茶，藏著萬物風韻。\n「禾夏」物產豐饒，可能會遇見竹葉飄動的風景，或是順著稻香盈滿的浪潮，收穫水稻。',
    },
    taffeh: {
      landform: '黃色草原',
      tree: '芒果',
      desc: '星辰落下鋪成的砂礫，鋪成了「塔法」的草野。塔法的熱烈，是星辰的餘暉。金燦燦的玉米、芒果和向日葵，熱情響應著這片傳奇之地的無盡奇蹟。每個晨昏，金輝閃耀。\n「塔法」物產豐饒，可能會遇見高聳如傘的龍血樹，或許也會一不小心，一頭鑽入滋養了塔法的玉米叢中。',
    },
  },
  en: {
    hexia: {
      landform: 'Verdant Plains',
      tree: 'Plum',
      desc: 'A rare splash of refreshing green across the Starsea weaves together "Hexia". Gentle breezes sweep over its fertile soil, where morning tea holds the essence of all living things.\nBountiful "Hexia" may greet you with rustling bamboo groves, or guide you along fragrant golden waves of ripening rice.',
    },
    taffeh: {
      landform: 'Golden Savanna',
      tree: 'Mango',
      desc: 'Sands forged from fallen stardust stretch out into the grasslands of "Taffeh". Its warmth glows with the afterlight of stars—golden corn, ripe mangoes, and sunflowers answer the endless wonders of this fabled land at every dawn and dusk.\nBountiful "Taffeh" may surprise you with towering umbrella-like Dragon Trees, or lead you straight into the cornfields that nourish the land.',
    },
  },
  ja: {
    hexia: {
      landform: '緑の平原',
      tree: 'スモモ',
      desc: '星の海でも希少な爽やかな緑が織りなす「ヘシャ」。肥沃な大地をそよ風が吹き抜け、朝の清らかなお茶には万物の趣が宿っています。\n豊かな実りに恵まれた「ヘシャ」では、風にそよぐ竹林に出会ったり、稲穂の香り漂う波に導かれて米を収穫したりできます。',
    },
    taffeh: {
      landform: '黄金の草原',
      tree: 'マンゴー',
      desc: '流れ星の砂礫が敷き詰められた草原「タッファ」。その情熱は星々の余韻そのもの。黄金色のトウモロコシやマンゴー、ヒマワリがこの伝説の地の奇跡に応え、朝夕ごとに金色に輝きます。\n豊かな「タッファ」では、傘のように聳える竜血樹に出会ったり、大地を潤すトウモロコシ畑に迷い込んだりすることもあります。',
    },
  },
  ko: {
    hexia: {
      landform: '초록 평원',
      tree: '자두',
      desc: '별바다에서도 보기 드문 싱그러운 초록빛이 「헤샤」를 수놓습니다. 비옥한 대지 위로 산들바람이 불어오고, 아침 찻잔에는 만물의 운치가 담겨 있습니다.\n풍요로운 「헤샤」에서는 대나무 잎이 흩날리는 풍경을 만나거나, 벼 향기 가득한 물결을 따라 벼를 수확할 수 있습니다.',
    },
    taffeh: {
      landform: '황금 초원',
      tree: '망고',
      desc: '별이 내려앉아 이룬 모래가 「타파」의 초원을 펼쳤습니다. 타파의 열기는 별빛의 여운입니다. 황금빛 옥수수, 망고, 해바라기가 전설의 땅이 품은 기적에 화답하며 아침저녁으로 찬란히 빛납니다.\n풍요로운 「타파」에서는 우산처럼 우뚝 솟은 용혈수를 만나거나, 타파를 키워낸 옥수수밭 속으로 빠져들기도 합니다.',
    },
  },
  vi: {
    hexia: {
      landform: 'Đồng bằng xanh',
      tree: 'Mận',
      desc: 'Một sắc xanh tươi mát hiếm có giữa Biển Sao đã dệt nên 「Hexia」. Gió nhẹ lướt qua vùng đất màu mỡ của Hexia, chén trà sớm mai ẩn chứa phong vị của vạn vật.\n「Hexia」 trù phú sản vật: bạn có thể bắt gặp khung cảnh lá tre đung đưa, hoặc men theo làn sóng lúa thơm ngát để thu hoạch lúa nước.',
    },
    taffeh: {
      landform: 'Thảo nguyên vàng',
      tree: 'Xoài',
      desc: 'Những hạt cát bụi do các vì sao rơi xuống tạo thành đã trải nên thảo nguyên của 「Taffeh」. Sắc rực rỡ của Taffeh chính là ánh tà dương của tinh tú. Ngô vàng óng, xoài chín và hoa hướng dương nhiệt tình hưởng ứng vô vàn kỳ tích nơi vùng đất huyền thoại này; mỗi sớm mai hay hoàng hôn đều lấp lánh ánh vàng.\n「Taffeh」 trù phú sản vật: bạn có thể bắt gặp những cây Huyết Rồng cao vút như tán ô, hoặc vô tình lạc bước vào những rặng ngô đã nuôi dưỡng vùng đất Taffeh.',
    },
  },
};

function resolveGalaxyLocale(locale: string): GalaxyLocale | null {
  const lower = locale.toLowerCase();
  if (lower === 'zh-cn') return null;
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-hant') return 'zh-TW';
  if (lower.startsWith('zh')) return null;
  if (isVietnameseLanguage(locale)) return 'vi';
  if (lower.startsWith('ja')) return 'ja';
  if (lower.startsWith('ko')) return 'ko';
  return 'en';
}

const VI_STAR_ITEM_FALLBACK: Readonly<Record<string, string>> = {
  碎石: 'Đá Chế Tác',
  石英: 'Thạch Anh',
  铁矿石: 'Quặng Sắt',
  流金石: 'Đá Lưu Kim',
  贝壳: 'Vỏ Sò',
  银杏树: 'Cây Ngân Hạnh',
  栀子花丛: 'Bụi Hoa Dành Dành',
  竹子: 'Tre',
  杜鹃花丛: 'Bụi Hoa Đỗ Quyên',
  龙血树: 'Cây Huyết Rồng',
  仙人掌: 'Xương Rồng',
  迎客松: 'Tùng Nghênh Khách',
  沙漠玫瑰丛: 'Bụi Hồng Sa Mạc',
  鹤望兰丛: 'Bụi Thiên Điểu',
};

export function starItemLabel(item: { 'zh-CN': string; 'zh-TW': string; en: string }, locale: string): string {
  if (isVietnameseLanguage(locale)) {
    return VI_STAR_ITEM_FALLBACK[item['zh-CN']] ?? localizedItemName(item['zh-CN'], item.en, locale);
  }
  const lower = locale.toLowerCase();
  if (lower.startsWith('ja') || lower.startsWith('ko')) {
    return localizedItemName(item['zh-CN'], item.en, locale);
  }
  return handbookName(item, locale);
}

export function galaxyInfo(id: string, locale: string) {
  const key = resolveGalaxyLocale(locale);
  return key ? GALAXY_INFO[key][id] : undefined;
}
