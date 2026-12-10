import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHandbookProgress } from '@/hooks/useHandbookProgress';
import { daysUntilBirthday, handbookName } from '@/utils/handbook';
import { cuisineByName } from '@/utils/handbookCooking';
import { filterNeighbors, neighborById, neighbors } from '@/utils/handbookNeighbors';
import { isletById } from '@/utils/handbookStarsea';
import { HandbookItemIcon } from './handbook/HandbookItemIcon';
import {
  HandbookCard, HandbookChoice, HandbookHero, HandbookLayoutToggle, HandbookLink,
  HandbookModal, HandbookSearch, HandbookSection, handbookControl, handbookGrid,
  type HandbookLayout, type ProgressFilter,
} from './handbook/HandbookUI';

const neighborIds = new Set(neighborById.keys());

interface Props {
  open: boolean;
  onClose: () => void;
  initialNeighborId?: string | null;
  onJumpToRecipe?: (recipeId: string) => void;
  onJumpToStarsea?: (isletId: string) => void;
}

export function NeighborWorkbenchModal({ open, onClose, initialNeighborId, onJumpToRecipe, onJumpToStarsea }: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const [id, setId] = useState(initialNeighborId);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<ProgressFilter>('all');
  const [layout, setLayout] = useState<HandbookLayout>('grid');
  const { owned, saveFailed, toggle, mark } = useHandbookProgress('maapetit-neighbor-met-v1', neighborIds, open);

  const neighbor = id ? neighborById.get(id) : undefined;
  const visible = filterNeighbors(query, mode, owned);
  const name = neighbor && handbookName(neighbor.names, language);
  const recipe = neighbor && cuisineByName.get(neighbor.recipe.names['zh-CN']);
  const friend = neighbor?.friendId ? neighborById.get(neighbor.friendId) : undefined;
  const birthday = neighbor ? daysUntilBirthday(neighbor.birthday.month, neighbor.birthday.day) : 0;

  return (
    <HandbookModal open={open} onClose={onClose} onBack={neighbor ? () => setId(null) : undefined}
      title={t('handbook.neighborsTitle')} saveFailed={saveFailed}>
      {neighbor && name ? (
        <div key={neighbor.id} className="space-y-4">
          <HandbookHero name={name} icon={neighbor.names['zh-CN']} caption={`${neighbor.names.en} · ${neighbor.names['zh-TW']} · ${neighbor.nickname}`}>
            <p className="text-sm">{neighbor.hobbies.map((hobby) => hobby.endsWith('高手') ? `☆ ${hobby}` : hobby).join(' · ')}</p>
            <p className="text-sm text-text-secondary">{neighbor.playerNicknames.join(' · ')}</p>
            <button type="button" onClick={() => toggle(neighbor.id)} aria-pressed={owned.has(neighbor.id)} className={handbookControl}>
              {t(owned.has(neighbor.id) ? 'handbook.met' : 'handbook.markMet')}
            </button>
          </HandbookHero>
          <HandbookSection title={t('handbook.gifts')}>
            <div className="grid gap-3 md:grid-cols-3">
              {(['love', 'like', 'dislike'] as const).map((kind) => (
                <div key={kind} className="min-w-0 space-y-2 rounded-lg bg-bg-secondary p-3">
                  <h4 className="text-sm font-semibold">{t(`handbook.${kind}`)}</h4>
                  {neighbor.gifts[kind]?.map((gift) => gift.kind === 'tag' ? (
                    <div key={gift.name} className="rounded-md bg-bg-tertiary p-2 text-xs">
                      <p><strong>#{gift.name}</strong> · {t('handbook.itemCount', { count: gift.itemCount ?? 0 })}</p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {gift.preview?.map((name, index) => <span key={`${name}-${index}`} title={name}><HandbookItemIcon name={name} size={24} /></span>)}
                      </div>
                    </div>
                  ) : <HandbookLink key={gift.name} icon={gift.name}>{gift.name}</HandbookLink>)}
                </div>
              ))}
            </div>
            <p className="text-xs text-text-secondary">{t('handbook.giftTags')}</p>
          </HandbookSection>
          <HandbookSection title={t('handbook.signatureRecipe')}>
            <HandbookLink icon={neighbor.recipe.names['zh-CN']} onClick={recipe && onJumpToRecipe ? () => onJumpToRecipe(recipe.id) : undefined}>
              {handbookName(neighbor.recipe.names, language)} · {neighbor.recipe.names.en} {recipe && onJumpToRecipe ? ` · ${t('handbook.viewRecipe')} ›` : ''}
            </HandbookLink>
          </HandbookSection>
          <HandbookSection title={t('handbook.birthdaySchedule')}>
            <div className="flex flex-wrap gap-3 text-sm">
              <span>{t('handbook.birthday', neighbor.birthday)} · {birthday ? t('handbook.daysUntil', { count: birthday }) : t('handbook.today')}</span>
              {neighbor.schedule ? <>
                <span>{t('handbook.out', { time: neighbor.schedule.out })}</span>
                <span>{t('handbook.home', { time: neighbor.schedule.home })}</span>
              </> : <span className="text-text-secondary">{t('handbook.scheduleUnknown')}</span>}
            </div>
            {neighbor.bestieOutfit && <HandbookLink icon={neighbor.bestieOutfit.names['zh-CN']}>
              {handbookName(neighbor.bestieOutfit.names, language)} · {neighbor.bestieOutfit.names.en}
            </HandbookLink>}
          </HandbookSection>
          <HandbookSection title={t('handbook.abilities')}>
            <ul className="grid gap-2 sm:grid-cols-2">
              {neighbor.abilities.map((ability) => (
                <li key={ability.name} className={`rounded-lg p-2 text-sm ${ability.common ? 'bg-bg-secondary' : 'border border-accent/40 bg-accent/10'}`}>
                  <strong>Lv.{ability.level} · {ability.name}</strong>
                  <p className="text-text-secondary">{ability.desc}</p>
                </li>
              ))}
            </ul>
          </HandbookSection>
          <HandbookSection title={t('handbook.bond')}>
            <ul className="space-y-1 text-sm">
              {neighbor.bond.map(({ level, unlock }) => <li key={level}>Lv.{level} · {unlock}</li>)}
            </ul>
            {neighbor.rewards.length > 0 && <div className="flex flex-wrap gap-2">
              {neighbor.rewards.map(({ level, name }, index) => <HandbookLink key={index} icon={name}>Lv.{level} · {name}</HandbookLink>)}
            </div>}
            {friend && <HandbookLink icon={friend.names['zh-CN']} onClick={() => setId(friend.id)}>
              {t('handbook.friend')} · {handbookName(friend.names, language)} ›
            </HandbookLink>}
          </HandbookSection>
          <HandbookSection title={t('handbook.encounters')}>
            <div className="flex flex-wrap gap-2">
              {neighbor.encounterIsletIds.length ? neighbor.encounterIsletIds.map((isletId) => {
                const islet = isletById.get(isletId);
                return islet && <HandbookLink key={isletId} onClick={onJumpToStarsea && (() => onJumpToStarsea(isletId))}>
                  {handbookName(islet.names, language)} ›
                </HandbookLink>;
              }) : <p className="text-sm text-text-secondary">{t('handbook.noResults')}</p>}
            </div>
          </HandbookSection>
        </div>
      ) : (
        <div className="space-y-4">
          <HandbookChoice value={mode} label={t('handbook.progress')} onChange={setMode} options={[
            { id: 'all', label: `${t('handbook.all')} (${neighbors.length})` },
            { id: 'missing', label: `${t('handbook.unmet')} (${neighbors.length - owned.size})` },
            { id: 'owned', label: `${t('handbook.met')} (${owned.size})` },
          ]} />
          <div className="flex flex-wrap gap-2">
            <HandbookSearch value={query} onChange={setQuery} />
            <HandbookLayoutToggle value={layout} onChange={setLayout} />
            {visible.length > 0 && <button type="button" className={handbookControl}
              onClick={() => mark(visible.map((item) => item.id), visible.some((item) => !owned.has(item.id)))}>
              {t(visible.every((item) => owned.has(item.id)) ? 'handbook.unmarkAll' : 'handbook.markAll')}
            </button>}
          </div>
          {visible.length ? <div className={layout === 'grid' ? handbookGrid : 'space-y-2'}>
            {visible.map((item) => <HandbookCard key={item.id} name={handbookName(item.names, language)} icon={item.names['zh-CN']}
              layout={layout} onOpen={() => setId(item.id)}
              badge={item.hobbies.find((hobby) => hobby.includes('高手')) ?? item.hobbies[0]}
              subtitle={<>{item.names.en} · {item.nickname}<br/>{t('handbook.birthday', item.birthday)} · {handbookName(item.recipe.names, language)}</>}
              mark={{ checked: owned.has(item.id), label: `${t('handbook.markMet')} · ${handbookName(item.names, language)}`, onToggle: () => toggle(item.id) }} />)}
          </div> : <p className="text-sm text-text-secondary">{t('handbook.noResults')}</p>}
        </div>
      )}
    </HandbookModal>
  );
}
