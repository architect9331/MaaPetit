/**
 * 「背包」：一个账号每样东西有几件，食材也在里面。扫描背包读到的由宿主存进来，页面上手动改的也只从这里存。
 *
 * 存在应用数据目录 `config/backpack/CN/<uid>.json`，还没有识别到游戏账号时用 `config/backpack/default.json`。桌面端和局域网页面读写同一份。
 */
import { useTranslation } from 'react-i18next';
import { createAccountRecordStore } from '@/records/account';
import { useRecordNotice, type RecordNotice } from '@/records/account/store';
import { ingredientsDamaged, knowsIngredients, withTyped, type EnteredCounts, type Inventory } from './inventory';

export interface Backpack {
  /** 背包里的每样东西，有几件、多确定 */
  inventory: Inventory;
  /** 识别到账号以前记下的还单独留着，没有并进这个账号 */
  before_account?: boolean;
}

/** 改的时候给编号和数量，见 `EnteredCounts`。页面先照填的显示，没存下再退回去 */
export const useBackpack = createAccountRecordStore<Backpack, Readonly<Record<string, EnteredCounts>>>(
  'backpack', 'message', (now, typed) => ({ ...now, inventory: withTyped(now.inventory, typed) }),
);

/** 灶台照着用的库存：就是背包那一份，谁都没看过、也没填过食材时是 null，还没读到时也是 */
export const useIngredientStock = (): Inventory | null => useBackpack(({ record }) => (record && knowsIngredients(record.inventory) ? record.inventory : null));

/** 灶台的页面关于库存要说的话：整份背包的，或者只有食材读不出来 */
export function useStockNotice(): RecordNotice | null {
  const { t } = useTranslation();
  const notice = useRecordNotice(useBackpack);
  const damaged = useBackpack(({ record }) => record !== null && ingredientsDamaged(record.inventory));
  return notice ?? (damaged ? { tone: 'error', text: t('records.ingredientsDamaged') } : null);
}

/** 读到了，里面一种食材也没记过：这时才能说「没有库存记录」。还没读到、读不出来时谁也不知道有没有 */
export const useNoStock = (): boolean =>
  useBackpack(({ record }) => record !== null && !knowsIngredients(record.inventory) && !ingredientsDamaged(record.inventory));

/** 读出当前账号的背包；之后别处存了新的会自动重读 */
export const loadBackpack = (): Promise<void> => useBackpack.getState().load();

/** 手动改一样东西的数量，食材也一样。记给页面上显示的那个账号。没有存下时提示并返回 false */
export const setMaterialCount = (id: string, counts: EnteredCounts): Promise<boolean> => useBackpack.getState().change({ [id]: counts });
