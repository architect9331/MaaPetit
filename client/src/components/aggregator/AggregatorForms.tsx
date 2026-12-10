import { useEffect, useId, useRef, useState } from 'react';
import { Info, Plus, Trash2, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { aggregatorMutate, getAggregatorIdentity, setAggregatorIdentity, getAggregatorClientToken, normalizeStarCode, setAggregatorOwnerToken } from '@/services/aggregatorService';
import type { AggregatorChannel, AggregatorIdentity, AggregatorItem, AggregatorMutateRequest } from '@/types/aggregator';
import { AggregatorDialog, Field, inputClass, buttonClass, primaryClass } from './AggregatorDialog';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { CHANNEL_OWNER_ENDPOINT, FEATURED_FLOWER_TYPES, DEFAULT_VEGETABLE_CROPS, validateIdentityInput, validateShopPublishInput, validateVegetableRows, validateFlowerRows, validateConsignmentInput, validateWantedInput, extractOwnerEntriesFromMutationResponse, extractWantedMatches, buildVegetableTitle, buildVegetableContent, getCropPriceRange, type VegetableRowInput } from './aggregatorUtils';
import { buildPublishDraftIfDirty, clearPublishDraft, hasUnsavedPublishDraft, loadPublishDraft, resolvePublishDraftIdentity, retainUnsentVegetableRows, savePublishDraft, type PublishDraft } from './aggregatorDraft';
import { getAggregatorErrorKey } from './aggregatorUtils';

export function IdentityFields({ value, onChange }: { value: AggregatorIdentity; onChange: (next: AggregatorIdentity) => void }) {
  const { t } = useTranslation();
  return <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
    <Field label={t('aggregator.starCode')}><input className={inputClass} value={value.starCode} placeholder="AB12CD34" maxLength={20} onChange={e => onChange({ ...value, starCode: normalizeStarCode(e.target.value) })} autoComplete="off" /></Field>
    <Field label={t('aggregator.authorName')}><input className={inputClass} value={value.authorName} maxLength={30} onChange={e => onChange({ ...value, authorName: e.target.value })} /></Field>
    <Field label={t('aggregator.authorUid')}><input className={inputClass} inputMode="numeric" value={value.authorUid} maxLength={9} onChange={e => onChange({ ...value, authorUid: e.target.value })} /></Field>
  </div>;
}
export function IdentityDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(); const [identity, setIdentity] = useState(getAggregatorIdentity), [error, setError] = useState('');
  const save = () => {
    const issue = validateIdentityInput({ ...identity, requireStarCode: false });
    if (issue) { setError(t(`aggregator.validation.${issue.code}`)); return; }
    try { setAggregatorIdentity(identity); toast.success(t('aggregator.identitySaved')); onClose(); } catch { setError(t('aggregator.validation.invalid_star_code')); }
  };
  return <AggregatorDialog width={580} title={<span className="inline-flex items-center gap-2"><UserRound className="w-4 h-4 text-accent" /><span>{t('aggregator.identityTitle')}</span></span>} onClose={onClose} footer={<><button className={buttonClass} onClick={onClose}>{t('common.cancel')}</button><button className={primaryClass} onClick={save}>{t('common.save')}</button></>}>
    <p className="text-sm text-text-secondary">{t('aggregator.identityHint')}</p><IdentityFields value={identity} onChange={setIdentity} />{error && <p role="alert" className="text-error text-sm">{error}</p>}
  </AggregatorDialog>;
}

export function PublishDialog({ channel, onClose, onPublished }: { channel: AggregatorChannel; onClose: () => void; onPublished: (matches: AggregatorItem[]) => void }) {
  const { t } = useTranslation(); const id = useId(), lock = useRef(false);
  const initialized = useRef(false), publishedRef = useRef(false), savedIdentityRef = useRef<AggregatorIdentity>({ starCode: '', authorName: '', authorUid: '' });
  const initialDraftRef = useRef<PublishDraft | null>(null);
  if (!initialized.current) { savedIdentityRef.current = getAggregatorIdentity(); initialDraftRef.current = loadPublishDraft(channel); initialized.current = true; }
  const initialDraft = initialDraftRef.current;
  const restoredIdentity = resolvePublishDraftIdentity(initialDraft, savedIdentityRef.current);
  const [identity, setIdentity] = useState<AggregatorIdentity>(restoredIdentity), [names, setNames] = useState(initialDraft?.channel === 'shop' ? initialDraft.names : ''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [itemName, setItemName] = useState(initialDraft?.channel === 'wanted' ? initialDraft.itemName : ''), [itemCount, setItemCount] = useState(initialDraft && 'itemCount' in initialDraft ? initialDraft.itemCount : '1'), [post, setPost] = useState(initialDraft?.channel === 'wanted' ? initialDraft.post : '');
  const [vegetables, setVegetables] = useState<VegetableRowInput[]>(() => initialDraft?.channel === 'vegetable_price' ? initialDraft.vegetables : [{ starCode: savedIdentityRef.current.starCode, authorName: savedIdentityRef.current.authorName, gameUid: savedIdentityRef.current.authorUid, cropName: '小麦', price: '', note: '' }]);
  const [flowers, setFlowers] = useState(() => initialDraft?.channel === 'featured_flower' ? initialDraft.flowers : [{ flower: FEATURED_FLOWER_TYPES[0] as string, starCode: savedIdentityRef.current.starCode }]);
  const [consignments, setConsignments] = useState(() => initialDraft?.channel === 'consignment' ? initialDraft.consignments : [{ itemName: '', itemCount: '1' }]);
  const [restoredFromDraft, setRestoredFromDraft] = useState(initialDraft !== null);
  const form = channel === 'shop' ? { names, identity }
    : channel === 'vegetable_price' ? { vegetables }
      : channel === 'featured_flower' ? { flowers }
        : channel === 'consignment' ? { consignments, identity } : { itemName, itemCount, post, identity };
  const hasUnsavedDraft = hasUnsavedPublishDraft(channel, form, savedIdentityRef.current);
  useEffect(() => {
    if (publishedRef.current) return;
    const draft = buildPublishDraftIfDirty(channel, form, savedIdentityRef.current);
    if (draft) savePublishDraft(channel, draft);
    else { clearPublishDraft(channel); setRestoredFromDraft(false); }
  }, [channel, identity, names, vegetables, flowers, consignments, itemName, itemCount, post]);
  const resetDraft = () => {
    const latestIdentity = getAggregatorIdentity();
    savedIdentityRef.current = latestIdentity;
    setIdentity(latestIdentity); setNames(''); setVegetables([{ starCode: latestIdentity.starCode, authorName: latestIdentity.authorName, gameUid: latestIdentity.authorUid, cropName: '小麦', price: '', note: '' }]);
    setFlowers([{ flower: FEATURED_FLOWER_TYPES[0], starCode: latestIdentity.starCode }]); setConsignments([{ itemName: '', itemCount: '1' }]);
    setItemName(''); setItemCount('1'); setPost(''); setError(''); setRestoredFromDraft(false); clearPublishDraft(channel);
  };
  const changeVegetable = (index: number, patch: Partial<VegetableRowInput>) => setVegetables(rows => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  const publish = async () => {
    if (lock.current) return; setError('');
    const issue = channel === 'shop' ? validateShopPublishInput({ ...identity, rawItemNames: names }).error
      : channel === 'vegetable_price' ? validateVegetableRows(vegetables)
        : channel === 'featured_flower' ? validateFlowerRows(flowers)
          : channel === 'consignment' ? validateConsignmentInput({ ...identity, items: consignments })
            : validateWantedInput({ ...identity, itemName, itemCount });
    if (issue) { setError(`${t(`aggregator.validation.${issue.code}`)}${issue.detail ? ` · ${issue.detail}` : ''}`); return; }
    lock.current = true; setBusy(true); let completed = 0;
    try {
      const clientToken = getAggregatorClientToken();
      const requests: AggregatorMutateRequest[] = channel === 'shop'
        ? [{ action: 'create_shop_items_batch', data: { ...identity, itemNames: validateShopPublishInput({ ...identity, rawItemNames: names }).itemNames, authorClientToken: clientToken } }]
        : channel === 'vegetable_price' ? vegetables.map(row => ({ action: 'create_vegetable_price', data: { type: 'vegetable_price', title: buildVegetableTitle(row.cropName, Number(row.price)), content: buildVegetableContent(normalizeStarCode(row.starCode), row.gameUid, row.note), authorName: row.authorName, starCode: normalizeStarCode(row.starCode), gameUid: row.gameUid, additionalData: { cropName: row.cropName, price: Number(row.price), unit: '碎钱' }, authorClientToken: clientToken } }))
          : channel === 'featured_flower' ? [{ action: 'create_featured_flowers', data: { items: flowers.map(row => ({ ...row, starCode: normalizeStarCode(row.starCode) })) } }]
            : channel === 'consignment' ? [{ action: 'create_consignment_items_batch', data: { items: consignments.map(row => ({ ...identity, ...row, itemCount: Number(row.itemCount) })), authorClientToken: clientToken } }]
              : [{ action: 'create_wanted_item', data: { ...identity, itemName, itemCount: Number(itemCount), miyoushePost: post, clientToken, authorClientToken: clientToken } }];
      let matches: AggregatorItem[] = [];
      for (const request of requests) {
        const response = await aggregatorMutate(request);
        for (const entry of extractOwnerEntriesFromMutationResponse(response)) setAggregatorOwnerToken(CHANNEL_OWNER_ENDPOINT[channel], entry.id, entry.ownerToken);
        matches = [...matches, ...extractWantedMatches(response.data)]; completed++;
      }
      publishedRef.current = true;
      clearPublishDraft(channel); setRestoredFromDraft(false);
      toast.success(t('aggregator.published')); onPublished(matches);
    } catch (cause) {
      // Retain only unsent/failed rows so a retry cannot duplicate successful friends.
      if (channel === 'vegetable_price' && completed) setVegetables(rows => retainUnsentVegetableRows(rows, completed));
      setError(`${completed ? `${t('aggregator.partialPublished', { count: completed })} ` : ''}${t(getAggregatorErrorKey(cause))}`);
    } finally { lock.current = false; setBusy(false); }
  };
  return <AggregatorDialog width={620} title={`${t('aggregator.publish')} · ${t(`aggregator.channels.${channel}`)}`} busy={busy} onClose={onClose}
    closeOnBackdrop={!hasUnsavedDraft} onBackdropBlocked={() => toast.info(t('aggregator.backdropCloseHint'), { id: 'aggregator-publish-backdrop-hint' })}
    footer={<><div className="mr-auto min-w-24">{hasUnsavedDraft ? <button type="button" className={buttonClass} disabled={busy} onClick={resetDraft}>{t('aggregator.clearDraft')}</button> : <span aria-hidden="true" className="invisible pointer-events-none">{t('aggregator.clearDraft')}</span>}</div><button className={buttonClass} disabled={busy} onClick={onClose}>{t('common.cancel')}</button><button className={primaryClass} disabled={busy} type="submit" form={id}>{busy ? t('common.loading') : t('aggregator.publish')}</button></>}>
    <form id={id} onSubmit={event => { event.preventDefault(); void publish(); }}>
      <fieldset disabled={busy} className="space-y-4 min-w-0">
        {restoredFromDraft && <p role="status" className="rounded-lg bg-accent/10 px-3 py-2 text-xs text-text-secondary">{t('aggregator.draftRestored')}</p>}
        <p className="text-sm text-text-secondary">{t('aggregator.publishHint')}</p>
        {!['vegetable_price', 'featured_flower'].includes(channel) && <IdentityFields value={identity} onChange={setIdentity} />}
        {channel === 'shop' && <Field label={t('aggregator.batchNames')}><textarea className={`${inputClass} min-h-36`} value={names} onChange={e => setNames(e.target.value)} placeholder={t('aggregator.batchHint')} /></Field>}
        {channel === 'vegetable_price' && <>
          {vegetables.map((row, i) => {
            const range = getCropPriceRange(row.cropName);
            return <section key={i} className="space-y-3 py-3 border-b border-border last:border-b-0">
              <div className="flex justify-between items-center"><h3 className="font-medium text-sm">{t('aggregator.friendRow', { count: i + 1 })}</h3><button type="button" disabled={vegetables.length === 1} className={buttonClass} aria-label={t('aggregator.removeRow')} onClick={() => setVegetables(rows => rows.filter((_, index) => index !== i))}><Trash2 className="w-4 h-4" /></button></div>
              <IdentityFields value={{ starCode: row.starCode, authorName: row.authorName, authorUid: row.gameUid }} onChange={v => changeVegetable(i, { starCode: v.starCode, authorName: v.authorName, gameUid: v.authorUid })} />
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3"><Field label={t('aggregator.crop')}><SelectDropdown align="start" ariaLabel={t('aggregator.crop')} disabled={busy} value={row.cropName} onChange={val => changeVegetable(i, { cropName: val })} triggerClassName="!h-[38px] text-sm" minMenuWidth={150} options={DEFAULT_VEGETABLE_CROPS.map(crop => ({ value: crop, label: crop }))} /></Field><Field label={`${t('aggregator.price')} (${range[0]}–${range[1]})`}><input className={inputClass} type="number" min={range[0]} max={range[1]} step="any" value={row.price} onChange={e => changeVegetable(i, { price: e.target.value })} /></Field><Field label={t('aggregator.note')}><input className={inputClass} value={row.note} maxLength={500} onChange={e => changeVegetable(i, { note: e.target.value })} /></Field></div>
            </section>;
          })}
          <button type="button" disabled={vegetables.length >= 50} className={buttonClass} onClick={() => setVegetables(rows => [...rows, { ...rows[rows.length - 1], price: '', cropName: '小麦' }])}><Plus className="w-4 h-4" />{t('aggregator.addFriend')}</button>
        </>}
        {channel === 'featured_flower' && <>
          {flowers.map((row, i) => <div key={i} className="flex items-end gap-2"><div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3"><Field label={t('aggregator.flower')}><SelectDropdown align="start" ariaLabel={t('aggregator.flower')} disabled={busy} value={row.flower} onChange={val => setFlowers(rows => rows.map((r, n) => n === i ? { ...r, flower: val } : r))} triggerClassName="!h-[38px] text-sm" minMenuWidth={150} options={FEATURED_FLOWER_TYPES.map(f => ({ value: f, label: f }))} /></Field><Field label={t('aggregator.starCode')}><input className={inputClass} value={row.starCode} onChange={e => setFlowers(rows => rows.map((r, n) => n === i ? { ...r, starCode: normalizeStarCode(e.target.value) } : r))} /></Field></div><button type="button" className={buttonClass} disabled={flowers.length === 1} aria-label={t('aggregator.removeRow')} onClick={() => setFlowers(rows => rows.filter((_, n) => n !== i))}><Trash2 className="w-4 h-4" /></button></div>)}
          <button type="button" className={buttonClass} disabled={flowers.length >= 50} onClick={() => setFlowers(rows => [...rows, { flower: FEATURED_FLOWER_TYPES[0], starCode: identity.starCode }])}><Plus className="w-4 h-4" />{t('aggregator.addRow')}</button>
        </>}
        {channel === 'consignment' && <>
          {consignments.map((row, i) => <div key={i} className="flex items-end gap-2"><div className="flex-1 grid grid-cols-[minmax(0,1fr)_100px] gap-3"><Field label={t('aggregator.itemName')}><input className={inputClass} value={row.itemName} onChange={e => setConsignments(rows => rows.map((r, n) => n === i ? { ...r, itemName: e.target.value } : r))} /></Field><Field label={t('aggregator.quantity')}><input className={inputClass} type="number" min="1" step="1" value={row.itemCount} onChange={e => setConsignments(rows => rows.map((r, n) => n === i ? { ...r, itemCount: e.target.value } : r))} /></Field></div><button type="button" className={buttonClass} disabled={consignments.length === 1} aria-label={t('aggregator.removeRow')} onClick={() => setConsignments(rows => rows.filter((_, n) => n !== i))}><Trash2 className="w-4 h-4" /></button></div>)}
          <button type="button" className={buttonClass} disabled={consignments.length >= 50} onClick={() => setConsignments(rows => [...rows, { itemName: '', itemCount: '1' }])}><Plus className="w-4 h-4" />{t('aggregator.addRow')}</button>
        </>}
        {channel === 'wanted' && <><div className="grid grid-cols-[minmax(0,1fr)_100px] gap-3"><Field label={t('aggregator.itemName')}><input className={inputClass} value={itemName} onChange={e => setItemName(e.target.value)} /></Field><Field label={t('aggregator.quantity')}><input className={inputClass} type="number" min="1" value={itemCount} onChange={e => setItemCount(e.target.value)} /></Field></div><Field label={t('aggregator.communityPost')}><input className={inputClass} value={post} maxLength={2048} onChange={e => setPost(e.target.value)} /></Field><div className="rounded-[8px] border border-[var(--mp-selected-border)] bg-[var(--mp-accent-soft)] px-3 py-2.5 text-xs text-text-primary flex items-center gap-2"><Info className="w-4 h-4 text-accent shrink-0" /><span>{t('aggregator.matchHint')}</span></div></>}
        {error && <p role="alert" className="text-error text-sm whitespace-pre-wrap">{error}</p>}
      </fieldset>
    </form>
  </AggregatorDialog>;
}
