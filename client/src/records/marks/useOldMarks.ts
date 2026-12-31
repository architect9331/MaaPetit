/** For the page that asks the player whose the marks are that were made before each account had its own (`oldMarksStore.ts`) */
import { useEffect, useState } from 'react';
import type { RecordAccount } from '@/records/account';
import { notSavedText, useAccountChoice } from '@/records/account/store';
import { notifyToast } from '@/utils/notifyToast';
import { newMarks } from './handbookMarks';
import { useMarksStore } from './handbookMarksStore';
import { namedAccounts, settle, useWaitingLists } from './oldMarksStore';

export interface OldMarks {
  readonly accounts: readonly RecordAccount[];
  /** Null until the player has picked one: nobody guesses */
  readonly selected: string | null;
  readonly onSelect: (account: string) => void;
  /** How many marks the one that is picked gets; null as long as that is not known */
  readonly count: number | null;
  /** They are of the one that is picked. The pages show that account then */
  readonly give: () => Promise<void>;
  /** The player does not want to be asked again. The lists stay */
  readonly dismiss: () => void;
}

/** Null when there is nothing to ask: this browser has no such marks, an account has got them, or only one is known, which gets them without a question */
export function useOldMarks(): OldMarks | null {
  const { name, record, read, save } = useMarksStore();
  const old = useWaitingLists();
  const choice = useAccountChoice(record?.accounts);
  const accounts = namedAccounts(record?.accounts ?? []);
  const [selected, onSelect] = useState<string | null>(null);
  const [gets, setGets] = useState<{ account: string; count: number } | null>(null);

  useEffect(() => {
    if (!old || selected === null) return undefined;
    let current = true;
    const known = (count: number | null) => { if (current) setGets(count === null ? null : { account: selected, count }); };
    read(selected).then((theirs) => known(newMarks(theirs, { old })), () => known(null));
    return () => { current = false; };
  }, [old, read, record, selected]);

  if (!old || accounts.length < 2) return null;
  return {
    accounts,
    selected,
    onSelect,
    count: gets?.account === selected ? gets.count : null,
    give: async () => {
      if (selected === null) return;
      try {
        await save(selected, { old });
      } catch {
        notifyToast('error', notSavedText(name));
        return;
      }
      settle();
      if (choice?.selected !== selected) choice?.onSelect(selected);
    },
    dismiss: () => void settle(),
  };
}
