/**
 * 菜市：一种作物在自己的星球和好友那边各卖几个，一共卖多少钱。
 *
 * 核验自客户端官方配置表 ed.obb：BCropTradingCfg / BCropTradingLimitCfg / BCropTradingNumCfg
 */
import type { CropDef } from './cropPlantingData';
import { resolveExtraCropLocale, formatExtraMarketAdvice } from './cropPlantingLocales';
import { isVietnameseLanguage } from './gameNames';


export const CROP_MARKET_CONSTANTS = {
  dailyTotalLimit: 200,
  ownPerCropLimit: 50,
  friendPerCropLimit: 50,
  nonCurrentPeriodDiscountPct: 50,
  profitHighlightPct: 200,
};

export interface MarketPlanResult {
  crop: CropDef;
  unitBasePrice: number;
  ownUnitPrice: number;
  friendUnitPrice: number;
  sellOwnCount: number;
  sellFriendCount: number;
  remainingCount: number;
  totalRevenue: number;
  ownOnlyRevenue: number;
  friendExtraGain: number;
  nonCurrentLoss: number;
  adviceZh: string;
  adviceEn: string;
  adviceVi: string;
  adviceLocalized: (language: string) => string;
  adviceTone: 'success' | 'warning' | 'info';
}

/** 计算本星与好友星/星空街市菜价板的最优出货分配（严格遵守本星 50 / 好友星 50 / 每日总量 200 / 非当期 5 折） */
export function evaluateCropMarketPlan(params: {
  crop: CropDef;
  quantity: number;
  isCurrentPeriod: boolean;
  ownPricePct: number;
  friendPricePct: number;
  dailyUsedSoFar: number;
  useKingUnit?: boolean;
}): MarketPlanResult {
  const { crop, isCurrentPeriod, ownPricePct, friendPricePct } = params;
  const qty = Math.max(0, Math.floor(params.quantity));
  const dailyRemain = Math.max(
    0,
    CROP_MARKET_CONSTANTS.dailyTotalLimit - Math.max(0, Math.floor(params.dailyUsedSoFar)),
  );
  const unitBasePrice = params.useKingUnit ? crop.kingPrice : crop.basePrice;
  const periodFactor = isCurrentPeriod ? 1 : CROP_MARKET_CONSTANTS.nonCurrentPeriodDiscountPct / 100;

  const fullOwnUnitPrice = Math.round(unitBasePrice * (ownPricePct / 100));
  const fullFriendUnitPrice = Math.round(unitBasePrice * (friendPricePct / 100));
  const ownUnitPrice = Math.round(unitBasePrice * (ownPricePct / 100) * periodFactor);
  const friendUnitPrice = Math.round(unitBasePrice * (friendPricePct / 100) * periodFactor);

  // 优先卖给报价更高的一侧（各自单作物上限 50，且合计不超过今日剩余额度）
  let sellOwnCount = 0;
  let sellFriendCount = 0;
  let left = Math.min(qty, dailyRemain);

  if (friendPricePct > ownPricePct) {
    sellFriendCount = Math.min(left, CROP_MARKET_CONSTANTS.friendPerCropLimit);
    left -= sellFriendCount;
    sellOwnCount = Math.min(left, CROP_MARKET_CONSTANTS.ownPerCropLimit);
  } else {
    sellOwnCount = Math.min(left, CROP_MARKET_CONSTANTS.ownPerCropLimit);
    left -= sellOwnCount;
    sellFriendCount = Math.min(left, CROP_MARKET_CONSTANTS.friendPerCropLimit);
  }

  const totalRevenue = sellOwnCount * ownUnitPrice + sellFriendCount * friendUnitPrice;
  const ownOnlyCount = Math.min(qty, dailyRemain, CROP_MARKET_CONSTANTS.ownPerCropLimit);
  const ownOnlyRevenue = ownOnlyCount * ownUnitPrice;
  const friendExtraGain = Math.max(0, totalRevenue - ownOnlyRevenue);
  const fullPeriodRevenue = sellOwnCount * fullOwnUnitPrice + sellFriendCount * fullFriendUnitPrice;
  const nonCurrentLoss = isCurrentPeriod ? 0 : Math.max(0, fullPeriodRevenue - totalRevenue);
  const remainingCount = Math.max(0, qty - sellOwnCount - sellFriendCount);

  let adviceZh: string;
  let adviceEn: string;
  let adviceVi: string;
  let adviceKind: 'empty' | 'limit' | 'off_period' | 'high_friend' | 'high_own' | 'mid' | 'low';
  let adviceTone: 'success' | 'warning' | 'info' = 'info';

  if (qty === 0) {
    adviceKind = 'empty';
    adviceZh = '请输入可出售的作物数量，再查看出货建议。';
    adviceEn = 'Enter the number of crops available to see a selling plan.';
    adviceVi = 'Nhập số nông sản có thể bán để xem gợi ý.';
  } else if (dailyRemain === 0) {
    adviceKind = 'limit';
    adviceZh = '今日菜市出货额度已用完，剩余作物可留待额度刷新后再出售。';
    adviceEn = "Today's market selling limit has been reached. Sell the remaining crops after the limit resets.";
    adviceVi = 'Hạn mức bán nông sản hôm nay đã hết; hãy giữ phần còn lại chờ làm mới hạn mức rồi bán.';
    adviceTone = 'warning';
  } else if (!isCurrentPeriod) {
    adviceKind = 'off_period';
    adviceZh = '非当期收获作物会直接打 5 折，不建议现在卖给菜市（留作烹饪/堆肥原料更划算）。';
    adviceEn = 'Off-period harvest suffers a 50% penalty; better keep for cooking or compost instead of selling.';
    adviceVi = 'Nông sản không thuộc đợt hiện tại sẽ bị giảm 50% giá; nên giữ để nấu ăn hoặc ủ phân sẽ lời hơn.';
    adviceTone = 'warning';
  } else if (Math.max(ownPricePct, friendPricePct) >= CROP_MARKET_CONSTANTS.profitHighlightPct) {
    if (friendPricePct > ownPricePct) {
      adviceKind = 'high_friend';
      adviceZh = `好友/街市报价已达高利润区（${friendPricePct}%），建议优先串门出货 ${sellFriendCount} 颗，比本星多赚 ${friendExtraGain} 碎钱！`;
      adviceEn = `Friend/Bazaar price hit high-profit tier (${friendPricePct}%): sell ${sellFriendCount} there first for +${friendExtraGain} extra coins!`;
      adviceVi = `Giá ở đảo bạn bè/Chợ đã vào vùng lãi cao (${friendPricePct}%): nên sang đó bán trước ${sellFriendCount} quả, lãi hơn đảo nhà +${friendExtraGain} Xu!`;
    } else {
      adviceKind = 'high_own';
      adviceZh = `本星报价已达高利润区（${ownPricePct}%），直接在本星出货 ${sellOwnCount} 颗落袋为安！`;
      adviceEn = `Home market hit high-profit tier (${ownPricePct}%): sell ${sellOwnCount} locally right away!`;
      adviceVi = `Giá tại đảo nhà đã vào vùng lãi cao (${ownPricePct}%): bán ngay ${sellOwnCount} quả tại nhà để chốt lời!`;
    }
    adviceTone = 'success';
  } else if (Math.max(ownPricePct, friendPricePct) >= 150) {
    adviceKind = 'mid';
    adviceZh = '当前属于中等偏高价位，可按需出货，或顺手去星空街市公共菜价板看看有没有 200%+ 高价星。';
    adviceEn = 'Solid mid-high price: safe to sell, or check the Galactic Bazaar board for a 200%+ planet.';
    adviceVi = 'Mức giá khá ổn: có thể bán tùy nhu cầu, hoặc ghé bảng giá Chợ Ngân Hà tìm hành tinh thu mua trên 200%.';
    adviceTone = 'info';
  } else {
    adviceKind = 'low';
    adviceZh = '当前报价偏低（<150%），建议留着等 12:00 / 20:00 刷价，或去星空街市公共菜价板找高价星出货。';
    adviceEn = 'Low price (<150%): wait for the 12:00 / 20:00 price reset or visit a higher-priced planet via Bazaar.';
    adviceVi = 'Giá đang thấp (<150%): nên chờ đợt làm mới giá lúc 12:00 / 20:00 hoặc sang Chợ Ngân Hà tìm đảo thu mua giá cao hơn.';
    adviceTone = 'warning';
  }

  const adviceLocalized = (language: string): string => {
    const extra = resolveExtraCropLocale(language);
    if (extra) {
      return formatExtraMarketAdvice(extra, adviceKind, {
        friendPricePct,
        ownPricePct,
        sellFriendCount,
        sellOwnCount,
        friendExtraGain,
      });
    }
    if (isVietnameseLanguage(language)) return adviceVi;
    return language.toLowerCase().startsWith('zh') ? adviceZh : adviceEn;
  };

  return {
    crop,
    unitBasePrice,
    ownUnitPrice,
    friendUnitPrice,
    sellOwnCount,
    sellFriendCount,
    remainingCount,
    totalRevenue,
    ownOnlyRevenue,
    friendExtraGain,
    nonCurrentLoss,
    adviceZh,
    adviceEn,
    adviceVi,
    adviceLocalized,
    adviceTone,
  };
}
