// The one chat (docs/contracts/stage5.md). Every conversation in Kea is this component with different context
// attached: a chat's own page (`page`), and the column beside a document, a pipeline's map or any other file (`side`).
// The conversation is the one kept under `tabId` (core/chat/store.ts), run by lib/assistant.ts and kept on this PC by
// core/chat/keep.ts. What differs between places comes from the editor the tab registered (its noun, its tools) and
// from the packs' own pieces (slots "chat.strip" above the message box, "chat.start" for a run the AI proposes,
// "chat.empty" under an empty chat's heading).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Eye, FileText, Plus, Square, X } from 'lucide-react';
import { setting, useSettings } from '../settings';
import { useTabs, editorRegistry, toast } from '../../store';
import { api, type PlanUsage } from '../../lib/api';
import { jobs } from '../../lib/api/jobs';
import { ask, stop, noteAnswer } from '../../lib/assistant';
import { answerAsk, openAsk } from '../../lib/askPerson';
import { addAttachment, isAttachable, ATTACHABLE, type Attachment } from '../../lib/attachments';
import { uid } from '../../lib/util';
import { useAiProvider, useEngineChoice } from '../account/aiChoiceUi';
import { PackSlot } from '../packs/PackSlot';
import { openBar } from '../vault/bar';
import { under, useSpaces, useWorkspace, workspaceOf } from '../../lib/spaces';
import { useAssistant, emptyChat, draftOf, setDraft, setFocus, patchChat } from './store';
import { EnginePicker, needsSetUp, useEngineInfo } from './EnginePicker';
import { RateAnswer } from './RateAnswer';
import { LinkCards } from './LinkCards';
import { addFileCard, syncLinks, takeCards, useLinkCards } from './links';
import { Item, KeySetup, Steps, UsageBars, fmt, group, starters } from './parts';
import { AiSetup } from './AiSetup';
import '../../styles/ai.css';
import '../../styles/assistant.css';
import '../../styles/selection.css';
import './chat.css';

/** A file picked in the bar for the next message of one chat (the bar's "A picture or PDF, for this message"). */
export const pickMessageFiles = (tabId: string) => window.dispatchEvent(new CustomEvent('kea:chat-files', { detail: tabId }));

export function Chat({ tabId, variant, empty }: { tabId: string; variant: 'page' | 'side'; empty?: ReactNode }) {
  const page = variant === 'page';
  const key = useAssistant((s) => s.key);
  const tab = useTabs((s) => s.tabs.find((t) => t.id === tabId));
  const chat = useAssistant((s) => s.chats[tabId]) || emptyChat();
  const hooks = editorRegistry.get(tabId)?.ai;
  // The workspace a file is in ('school', 'work', 'custom'; '' in none): a file not saved yet is in the picked one.
  const picked = useWorkspace();
  const spaces = useSpaces((s) => s.spaces);
  const fileSpace = tab?.path ? workspaceOf(spaces.find((sp) => under(tab.path, sp.dir)) || null).kind.replace('everything', '') : picked.kind.replace('everything', '');
  // Each chat has its own unsent message.
  const input = useAssistant((s) => s.drafts[tabId]) ?? draftOf(tabId);
  const setInput = (v: string) => setDraft(tabId, v);
  // A highlighted passage sent with Ask Kea, shown as a chip until the message goes.
  const focus = useAssistant((s) => s.focus[tabId]);
  const listRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // (Which AI runs this chat: core/account/aiChoice.ts.)
  const provider = useAiProvider();
  const choice = useEngineChoice();
  // (The person's own Claude plan: its sign-in card and its limits. Another program says what it needs when asked.)
  const onPlan = provider === 'plan' && choice.engine === 'claude-code';
  // Kea's own AI (the default): no key or plan to set up, no maker's name on anything.
  const onKea = provider !== 'plan' && provider !== 'api';
  const showBars = useSettings((s) => s.values['assistant.usageBars']) !== false;
  const keepIncluded = useSettings((s) => s.values['ai.keepIncluded']) === true;
  const engineInfo = useEngineInfo(choice.engine);
  const [usage, setUsage] = useState<PlanUsage | null>(null);
  // Files waiting to go with the next message (a flier to recreate, concept images, a PDF brief).
  const [pending, setPending] = useState<Attachment[]>([]);
  const [dropHere, setDropHere] = useState(false);
  // Links and files going with the next message, as cards above the box (links.ts). A link anywhere in what is typed
  // makes one, a moment after the typing stops; a paste makes it at once.
  const cardCount = useLinkCards((s) => s.cards[tabId]?.length || 0);
  useEffect(() => {
    const t = setTimeout(() => syncLinks(tabId, input), 400);
    return () => clearTimeout(t);
  }, [tabId, input]);
  // How much the file holds, so the suggestions fit it (an empty page isn't offered "make the introduction stronger").
  const [paras, setParas] = useState<number | null>(null);
  const linked = false;
  useEffect(() => {
    setParas(null);
    if (page || !hooks || chat.items.length) return;
    let live = true;
    hooks
      .getDocument()
      .then((d) => live && setParas(d.full.split(/\n+/).filter((l) => l.trim()).length))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [tabId, !!hooks, chat.items.length, page]);

  useEffect(() => {
    if (!key) api.assistant.status().then((k) => useAssistant.getState().set({ key: k }));
  }, [key]);
  // On the Claude plan: the plan's latest usage.
  useEffect(() => {
    if (!onPlan) return;
    api.assistant.planUsage().then((u) => u && setUsage(u));
    return api.assistant.onPlanUsage(setUsage);
  }, [onPlan]);
  // New lines follow the conversation while you're at the bottom; scrolled up to read, it stays put.
  useEffect(() => {
    const el = listRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, [chat.items]);
  const toBottom = () =>
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  const fit = () => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(page ? 220 : 160, box.scrollHeight)}px`;
  };
  // Coming to a chat starts at its latest message, with the message box ready.
  useEffect(() => {
    toBottom();
    const t = setTimeout(fit, 50);
    return () => clearTimeout(t);
  }, [tabId]);

  // (A question the AI asked in the chat is waiting: what's typed below answers it. A background job's question too.)
  const asking = openAsk(chat.items);
  const jobAsking = !asking ? [...chat.items].reverse().find((i) => i.kind === 'job' && i.job?.state === 'running' && i.job.waiting && i.job.question) : undefined;
  const send = (look?: boolean) => {
    const t = input.trim();
    const clearBox = () => {
      setInput('');
      if (boxRef.current) boxRef.current.style.height = 'auto';
    };
    if (asking && t) {
      clearBox();
      noteAnswer(tabId, t);
      answerAsk(tabId, asking, t);
      return;
    }
    if (jobAsking && t && !pending.length && !cardCount && !focus) {
      clearBox();
      patchChat(tabId, (c) => ({ items: [...c.items, { id: uid(), kind: 'user', text: t }] }));
      toBottom();
      void jobs.answer(jobAsking.job!.id, t).catch((e) => toast(String(e?.message || e).replace(/^Error: /, ''), 'error'));
      return;
    }
    // (A link typed a moment ago gets its card before the message goes.)
    syncLinks(tabId, input);
    const cards = useLinkCards.getState().cards[tabId] || [];
    if (!t && !pending.length && !cards.length && !focus) return;
    // (While it works, what is typed goes into the answer under way, or next: assistant.ts followUp. Pictures, cards
    // and a highlighted passage wait for the answer to end.)
    if (chat.busy && (!t || pending.length || cards.length || focus || look)) return;
    toBottom();
    clearBox();
    setPending([]);
    const refs = takeCards(tabId);
    ask(tabId, t, { attachments: pending, ...(refs.length ? { refs } : {}), ...(look ? { look: true } : {}) });
  };
  const usable = !!tab;
  const canSend = usable && (!!input.trim() || pending.length > 0 || cardCount > 0 || !!focus);

  const attach = async (files: { name: string; data: Uint8Array | Blob }[]) => {
    const added: Attachment[] = [];
    for (const f of files) {
      // (Any other file dropped from this PC goes as a file card: Kea reads its text when the message is sent.)
      const from = !isAttachable(f.name) && typeof File !== 'undefined' && f.data instanceof File ? api.getPathForFile(f.data) : '';
      if (from) {
        if (!(await addFileCard(tabId, from))) toast(`${f.name}: Kea couldn’t add this file.`, 'error');
        continue;
      }
      if (!isAttachable(f.name)) {
        toast(`${f.name}: only images and PDFs go with a message. Use + to add other files to the project.`, 'error');
        continue;
      }
      try {
        added.push(await addAttachment(f.name, f.data));
      } catch (err: any) {
        toast(err.message || String(err), 'error');
      }
    }
    if (added.length) setPending((p) => [...p, ...added]);
    boxRef.current?.focus();
  };
  // (The bar's "A picture or PDF, for this message".)
  useEffect(() => {
    const on = async (e: Event) => {
      if ((e as CustomEvent).detail !== tabId) return;
      const files = await api.openDialog({ title: 'Add a picture or PDF', multi: true, filters: [{ name: 'Images and PDFs', extensions: ATTACHABLE }] });
      if (files.length) void attach(files);
    };
    window.addEventListener('kea:chat-files', on);
    return () => window.removeEventListener('kea:chat-files', on);
  }, [tabId]);
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  // While files are dragged over the chat, the window's "Drop to open" cover steps aside.
  useEffect(() => {
    document.body.classList.toggle('drop-to-claude', dropHere);
    return () => document.body.classList.remove('drop-to-claude');
  }, [dropHere]);

  const noun = hooks?.noun && hooks.noun !== 'chat' ? hooks.noun : '';
  // No AI of the person's own ready yet (nothing chosen, or the chosen program isn't on this PC or signed in): the
  // chat's first card sets one up.
  const setup = needsSetUp(choice.engine, engineInfo, keepIncluded) ? 'ai' : provider === 'api' && key && !key.hasKey ? 'key' : '';
  const used = chat.usage.input + chat.usage.output > 0 && setting('assistant.showUsage') !== false;
  return (
    <section
      className={`chat chat-${variant} ${dropHere ? 'drop-here' : ''} ${chat.items.length ? '' : 'is-empty'}`}
      data-chat={tabId}
      data-testid="chat"
      onDragOver={(e) => {
        if (!hasFiles(e) || !usable) return;
        e.preventDefault();
        e.stopPropagation();
        setDropHere(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropHere(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e) || !usable) return;
        // Files dropped here go with the message instead of opening (the window's drop handler sees the flag and only
        // clears its cover).
        e.preventDefault();
        (e.nativeEvent as any).keaTaken = true;
        setDropHere(false);
        void attach(Array.from(e.dataTransfer.files).map((f) => ({ name: f.name, data: f })));
      }}
    >
      {dropHere && <div className="as-drop">Drop to add to your message</div>}
      {setup === 'ai' ? (
        <AiSetup key={choice.engine} engine={choice.engine === 'kea-account' ? undefined : choice.engine} />
      ) : setup === 'key' ? (
        <KeySetup />
      ) : (
        <>
          <div className="chat-scroll" ref={listRef}>
            <div className="chat-thread ai-list as-list">
              {!chat.items.length &&
                (page ? (
                  empty
                ) : (
                  hooks &&
                  noun && (
                    <div className="chat-hint as-starters">
                      {starters(noun, { linked, paras }).map((s) => (
                        <button key={s} className="ai-chip" onClick={() => ask(tabId, s, { quiet: true, feature: 'sidebar:starter' })}>
                          {s}
                        </button>
                      ))}
                    </div>
                  )
                ))}
              {setting('assistant.showSteps')
                ? chat.items.map((it) => <Item key={it.id} it={it} tabId={tabId} />)
                : group(chat.items, chat.busy).map((g) =>
                    g.rate ? (
                      onKea ? (
                        <RateAnswer key={g.key} conv={g.rate.conv!} feature={g.rate.feature || 'sidebar:chat'} />
                      ) : null
                    ) : g.steps ? (
                      <Steps key={g.key} items={g.steps} live={g.live} tabId={tabId} />
                    ) : (
                      <Item key={g.key} it={g.it!} tabId={tabId} />
                    )
                  )}
              {chat.busy && setting('assistant.showSteps') && (
                <div className="ai-status">
                  <span className="dot-pulse" /> Working…
                </div>
              )}
            </div>
          </div>
          <div className="chat-composer">
            {/* (A pack's own strip for this file, told which workspace the file is in: School's "Choose the
                assignment" shows only for School's files.) */}
            {!page && <PackSlot name="chat.strip" tabId={tabId} kind={tab?.kind} workspace={fileSpace} />}
            <div className="chat-box" onClick={(e) => e.target === e.currentTarget && boxRef.current?.focus()}>
              <LinkCards tabId={tabId} />
              {pending.length > 0 && (
                <div className="as-pending">
                  {pending.map((a) => (
                    <div key={a.id} className="as-file" title={a.name}>
                      {a.mime.startsWith('image/') ? <img src={a.dataUrl} alt="" /> : <FileText size={16} />}
                      <span>{a.name}</span>
                      <button className="icon-btn sm" title="Remove" onClick={() => setPending((p) => p.filter((x) => x.id !== a.id))}>
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {focus && (
                <div className="as-focus" title="It works on exactly this passage">
                  <span className="as-focus-text">
                    {focus.where && <span className="as-focus-where">{focus.where}</span>}
                    {focus.text}
                  </span>
                  <button className="icon-btn sm" title="Don’t send this passage" onClick={() => setFocus(tabId, null)}>
                    <X size={12} />
                  </button>
                </div>
              )}
              <textarea
                ref={boxRef}
                rows={1}
                value={input}
                disabled={!usable}
                aria-label="Message"
                placeholder={asking || jobAsking ? 'Type your answer…' : noun ? `Ask about this ${noun}…` : 'Ask anything, or say what to make…'}
                onChange={(e) => {
                  setInput(e.target.value);
                  fit();
                }}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/') || f.type === 'application/pdf');
                  // (A pasted link has its card as soon as the text is in the box.)
                  if (!files.length) return void setTimeout(() => syncLinks(tabId, boxRef.current?.value || ''), 0);
                  e.preventDefault();
                  const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'application/pdf': 'pdf' };
                  void attach(files.map((f, i) => ({ name: f.name && f.name !== 'image.png' ? f.name : `pasted-${Date.now().toString(36)}${i || ''}.${EXT[f.type] || f.type.split('/')[1] || 'bin'}`, data: f })));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  } else if (e.key === 'Escape' && chat.busy) stop(tabId);
                }}
              />
              <div className="chat-bar">
                <button className="chat-btn" title="Add files, links, emails, notes or another chat to this project (Ctrl+K)" aria-label="Add to this project" data-testid="chat-add" onClick={() => openBar({ mode: 'add', chat: tabId })}>
                  <Plus size={17} />
                </button>
                {hooks && noun && !chat.busy && (
                  <button className="chat-btn" title="Send with a picture of what you see" aria-label="Send with a picture of what you see" disabled={!canSend} onClick={() => send(true)}>
                    <Eye size={16} />
                  </button>
                )}
                <span className="chat-bar-fill" />
                <EnginePicker
                  onPlan={onPlan}
                  showBars={showBars}
                  extra={
                    <>
                      {used && (
                        <div className="menu-note" title="Tokens this chat used, added up over every step. Cached input is the conversation so far, read again on each step at a small fraction of the cost of new input.">
                          This chat: {fmt(chat.usage.input + chat.usage.cached)} in{chat.usage.cached ? ` (${fmt(chat.usage.cached)} cached)` : ''} · {fmt(chat.usage.output)} out
                        </div>
                      )}
                      {onPlan && showBars && <UsageBars usage={usage} onRefresh={async () => setUsage(await api.assistant.planUsageRefresh())} />}
                    </>
                  }
                />
                {chat.busy && !((asking || jobAsking) && input.trim()) && !input.trim() ? (
                  <button className="chat-btn send" title="Stop (Esc)" aria-label="Stop" data-testid="chat-stop" onClick={() => stop(tabId)}>
                    <Square size={13} />
                  </button>
                ) : (
                  <button className="chat-btn send" title="Send (Enter)" aria-label="Send" data-testid="chat-send" disabled={!canSend} onClick={() => send()}>
                    <ArrowUp size={17} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
