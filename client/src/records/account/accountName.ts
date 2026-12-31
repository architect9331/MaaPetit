import i18n from '@/i18n';
import { maskUid } from '@/utils/uid';

/**
 * What an account is called where the player is told of one: in a question, a message or the log. The middle of its UID is masked, for he may send a picture of
 * that to somebody. Where he picks one himself he sees all of it (`components/ui/AccountPicker.tsx`).
 */
export const accountName = (account: string): string => (account.startsWith('CN:')
  ? i18n.t('cookingWorkbench.accountUid', { uid: maskUid(account.slice(3)) })
  : i18n.t('cookingWorkbench.accountDefault'));
