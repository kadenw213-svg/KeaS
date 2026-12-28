// Purchases waiting for the person, in this window (electron/core/logins/checkout.cjs; docs/contracts/stage15.md,
// section 10). The main process owns them; this keeps what it says and puts a purchase's approval card into the
// chat that asked for it (beside the call, for one asked for in a voice call). A purchase from a run with no one at it is queued, and shows under "Waiting for you"
// (shell/NeedsYou.tsx). The card itself is PurchaseCard.tsx, wherever it is drawn.
import { create } from 'zustand';
import { api } from '../../lib/api';
import type { Purchase, SavedCard } from '../../lib/api/pay';
import { uid } from '../../lib/util';
import { useTabs } from '../../store';
import { patchChat, useAssistant } from '../chat/store';
import { useVoice } from '../voice/store';

interface PayState {
  byId: Record<string, Purchase>;
  cards: SavedCard[] | null;
}
export const usePay = create<PayState>(() => ({ byId: {}, cards: null }));

/** How often, in words: "$20.00 a month", "$20.00, charged once", "$0.00 today, then $20.00 a month". */
export const priceWords = (p: Pick<Purchase, 'price' | 'every' | 'then'>) => (p.then ? `${p.price} today, then ${p.then.price}${p.then.every ? ` a ${p.then.every}` : ''}` : p.every ? `${p.price} a ${p.every}` : `${p.price}, charged once`);
export const cardWords = (c: { brand: string; last4: string }) => `${c.brand} ending ${c.last4}`;
/** How a purchase ended, in a few words (the chat keeps it with the card). */
export const endWords = (p: Purchase) => (p.state === 'paid' ? `Approved: ${priceWords(p)} to ${p.vendor}${p.card ? `, ${cardWords(p.card)}` : ''}` : p.state === 'declined' ? 'Not bought' : p.why || 'Not bought');

/** The saved cards (brand and last four digits only), read again after one was added, changed or removed. */
export async function loadCards(): Promise<SavedCard[]> {
  const r = await api.keaBrowser?.('cards').catch(() => null);
  const cards: SavedCard[] = r && r.ok ? r.value : [];
  usePay.setState({ cards });
  return cards;
}

/** The chat item a purchase's card is drawn in. */
const itemOf = (chat: string, id: string) => (useAssistant.getState().chats[chat]?.items || []).find((i) => i.kind === 'ask' && i.ask?.purchase === id);

function take(p: Purchase) {
  if (!p || !p.id) return;
  usePay.setState((s) => ({ byId: { ...s.byId, [p.id]: p } }));
  if (p.origin !== 'chat') return;
  // (Asked for in a voice call, which has no chat: the card shows beside the call. core/voice/VoiceButton.tsx.)
  if (/^call:/.test(p.chat)) {
    const v = useVoice.getState();
    if (p.state === 'waiting' && v.call.status !== 'off') {
      v.set({ purchase: p.id });
      void api.pay?.shown(p.id);
    } else if (v.purchase === p.id && p.state !== 'paying') v.set({ purchase: '' });
    return;
  }
  const open = useTabs.getState().tabs.some((t) => t.id === p.chat);
  const has = open && itemOf(p.chat, p.id);
  if (p.state === 'waiting' && open && !has) {
    const question = `A purchase to approve: ${p.item}, ${priceWords(p)}, at ${p.vendor}`;
    patchChat(p.chat, (c) => ({ items: [...c.items, { id: uid(), kind: 'ask', text: question, ask: { question, purchase: p.id, state: 'waiting' } }] }));
  }
  // (The main process waits for this before it counts on the person seeing the card; otherwise the purchase is queued.)
  if (p.state === 'waiting' && open) void api.pay?.shown(p.id);
  if (has && p.state !== 'waiting' && p.state !== 'paying') {
    patchChat(p.chat, (c) => ({ items: c.items.map((i) => (i.ask?.purchase === p.id ? { ...i, ask: { ...i.ask!, state: p.state === 'paid' ? 'answered' : 'skipped', answer: endWords(p) } } : i)) }));
  }
}

let started = false;
/** Follow the main process's purchases. Call once at app start. */
export function startPay() {
  if (started || !api.pay) return;
  started = true;
  api.pay.onChanged(take);
  void api.pay
    .list()
    .then((r) => r.ok && r.value.forEach(take))
    .catch(() => {});
}
