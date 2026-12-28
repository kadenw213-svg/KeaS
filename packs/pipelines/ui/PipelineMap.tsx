// A pipeline's map: what starts it and its steps, drawn from its description (pipeline.keapipe in its folder), with
// each step's state and cost from the run shown (the last one, or one picked from the list under the map). Nothing
// is edited here: a pipeline is changed by asking the AI in the chat beside it. The person's own buttons are here:
// Approve (once, and again after a change), the switch, Run and Stop, and Run on another PC.
import { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, MoreVertical, Pencil, Play, Square, Trash2 } from 'lucide-react';
import { api } from '../../../src/core/packs/api/api';
import { ask, editorRegistry, prompt, toast, useTabs, type Tab } from '../../../src/core/packs/api/store';
import { MenuButton } from '../../../src/core/packs/api/Popover';
import { openPaths } from '../../../src/core/packs/api/open';
import { ago, aiWords, fileOf, money, pipes, STATE_WORDS, took, usePipeline, whenNext, type Detail, type Run, type RunStep, type StepRow } from './api';
import { RunOnItems, SentRunChip } from './RunOn';
import './pipelines.css';

const W = 212;
const H = 74;
const GAP_X = 56;
const GAP_Y = 16;

interface Box {
  id: string;
  kind: 'trigger' | 'step';
  col: number;
  row: number;
  title: string;
  sub: string;
  after: string[];
}

/** Where everything goes: what starts it in the first column, each step one column after the steps it needs. */
export function layout(p: { triggers: { id: string; title: string; type: string }[]; starts: string; steps: StepRow[] }): { boxes: Box[]; cols: number; rows: number } {
  const boxes: Box[] = [];
  const starts = p.triggers.length ? p.triggers.map((t) => ({ id: `t:${t.id}`, title: t.title })) : [{ id: 't:hand', title: 'When you run it' }];
  starts.forEach((t, i) => boxes.push({ id: t.id, kind: 'trigger', col: 0, row: i, title: t.title, sub: 'Starts it', after: [] }));
  const col = new Map<string, number>();
  const ids = new Set(p.steps.map((s) => s.id));
  p.steps.forEach((s, i) => {
    // (No "after": the step before it, as the pipeline runs them.)
    const after = (s.after ? s.after.filter((a) => ids.has(a) && col.has(a)) : i ? [p.steps[i - 1].id] : []) as string[];
    const c = after.length ? Math.max(...after.map((a) => col.get(a) || 1)) + 1 : 1;
    col.set(s.id, c);
    const row = boxes.filter((b) => b.col === c).length;
    boxes.push({ id: s.id, kind: 'step', col: c, row, title: s.title, sub: aiWords(s), after: after.length ? after : starts.map((t) => t.id) });
  });
  return { boxes, cols: Math.max(...boxes.map((b) => b.col)) + 1, rows: Math.max(...boxes.map((b) => b.row)) + 1 };
}

function MapView({ p, run, picked, pick }: { p: Detail; run: Run | null; picked: string; pick: (id: string) => void }) {
  const { boxes, cols, rows } = useMemo(() => layout(p), [p]);
  const at = (b: Box) => ({ x: b.col * (W + GAP_X), y: b.row * (H + GAP_Y) });
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const stateOf = (id: string): RunStep | undefined => run?.steps.find((s) => s.id === id);
  return (
    <div className="pm-map" style={{ width: cols * (W + GAP_X) - GAP_X, height: rows * (H + GAP_Y) - GAP_Y }} data-testid="pipeline-map">
      <svg className="pm-lines" width="100%" height="100%" aria-hidden="true">
        {boxes.flatMap((b) =>
          b.after.map((a) => {
            const from = byId.get(a);
            if (!from) return null;
            const s = at(from);
            const e = at(b);
            const x1 = s.x + W;
            const y1 = s.y + H / 2;
            const x2 = e.x;
            const y2 = e.y + H / 2;
            const mid = (x1 + x2) / 2;
            return <path key={`${a}>${b.id}`} d={`M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`} />;
          })
        )}
      </svg>
      {boxes.map((b) => {
        const s = b.kind === 'step' ? stateOf(b.id) : undefined;
        const { x, y } = at(b);
        return b.kind === 'trigger' ? (
          <div key={b.id} className="pm-box trigger" style={{ left: x, top: y, width: W, height: H }}>
            <span className="pm-sub">{b.sub}</span>
            <span className="pm-title">{b.title}</span>
          </div>
        ) : (
          <button key={b.id} className={`pm-box step ${s?.state || ''} ${picked === b.id ? 'picked' : ''}`} style={{ left: x, top: y, width: W, height: H }} onClick={() => pick(b.id)} aria-pressed={picked === b.id} data-testid="pipeline-step">
            <span className="pm-title">{b.title}</span>
            <span className="pm-sub">{b.sub}</span>
            {s && s.state !== 'waiting' && (
              <span className="pm-state">
                <i className={`pm-dot ${s.state}`} /> {STATE_WORDS[s.state]}
                {s.cost ? ` · ${money(s.cost)}` : ''}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function StepDetail({ p, id, run }: { p: Detail; id: string; run: Run | null }) {
  const s = p.steps.find((x) => x.id === id);
  if (!s) return null;
  const r = run?.steps.find((x) => x.id === id);
  return (
    <aside className="pm-side" data-testid="pipeline-step-detail">
      <h3>{s.title}</h3>
      <p className="pm-quiet">{aiWords(s)}</p>
      {s.about && <p>{s.about}</p>}
      {r && r.state !== 'waiting' && (
        <div className="pm-run-step">
          <p className="pm-state">
            <i className={`pm-dot ${r.state}`} /> {STATE_WORDS[r.state]}
            {took(r) ? ` · ${took(r)}` : ''}
            {r.cost ? ` · ${money(r.cost)}` : ''}
          </p>
          {r.note && <p className="pm-quiet" data-testid="pipeline-step-note">{r.note}</p>}
          {r.error ? <p className="bad">{r.error}</p> : r.state === 'running' && r.line ? <p className="pm-quiet">{r.line}</p> : r.result ? <p className="pm-result">{r.result}</p> : null}
          {!!r.files?.length && (
            <ul className="pm-files">
              {r.files.slice(0, 8).map((f) => (
                <li key={f}>
                  <button className="link-btn" onClick={() => void openPaths([f])} title={f}>
                    {f.split(/[\\/]/).pop()}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <h4>Its instructions</h4>
      <pre className="pm-text">{p.stepText[id] || ''}</pre>
    </aside>
  );
}

export default function PipelineMap({ tab }: { tab: Tab; active: boolean }) {
  const path = tab.path || '';
  const older = /\.keaflow$/i.test(path);
  const [dir, setDir] = useState(older ? '' : path.replace(/[\\/]pipeline\.keapipe$/i, ''));
  const [problem, setProblem] = useState('');
  // An older pipeline file opened by hand: it becomes a folder, and this tab shows that.
  useEffect(() => {
    if (!older) return;
    pipes
      .convert(path)
      .then((row) => {
        useTabs.getState().updateTab(tab.id, { path: row.file, name: row.name });
        setDir(row.dir);
      })
      .catch((e) => setProblem(String(e?.message || e)));
  }, [older, path, tab.id]);
  const { p, error } = usePipeline(dir);
  const [picked, setPicked] = useState('');
  const [shown, setShown] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (p && !p.problem && tab.name !== p.name) useTabs.getState().updateTab(tab.id, { name: p.name });
  }, [p?.name, tab.id, tab.name, p]);

  // The chat beside the map: the AI is told which pipeline is open, and reads and changes it with its pipeline tools.
  const now = useRef<Detail | null>(null);
  now.current = p || null;
  useEffect(() => {
    const text = () => {
      const d = now.current;
      if (!d) return '';
      return [`# ${d.name}`, d.about, `Starts: ${d.starts || 'when asked'}`, d.web ? `Websites: ${d.web}` : '', d.guide, ...d.steps.map((s, i) => `## Step ${i + 1}: ${s.title} (${aiWords(s)})\n${d.stepText[s.id] || s.about || ''}`)].filter(Boolean).join('\n\n');
    };
    editorRegistry.set(tab.id, {
      // (Nothing to save: a pipeline's files are written when the AI saves it.)
      save: async () => true,
      ai: {
        noun: 'pipeline',
        workspace: true,
        feature: 'pipeline:builder-chat',
        context: () => (now.current ? `[Open pipeline: “${now.current.name}”, in the folder ${now.current.dir}. It is ${now.current.approved ? 'approved' : 'waiting for the person’s approval'}. Read it with pipeline_read and change it with pipeline_save (find_tools "pipeline"); never edit its files by hand.]` : '[Open: a pipeline]'),
        getDocument: async () => ({ full: text(), sections: [{ id: 'pipeline', label: now.current?.name || 'Pipeline', text: text() }] })
      }
    });
    return () => void editorRegistry.delete(tab.id);
  }, [tab.id]);

  if (!path) return <div className="pm-empty">A pipeline is made by describing it to the AI: open Pipelines and say what to automate.</div>;
  if (problem || error) return <div className="pm-empty bad">{problem || error}</div>;
  if (!p) return <div className="pm-empty" />;

  const run = p.runList.find((r) => r.id === shown) || p.runList[0] || null;
  const going = p.runList.find((r) => r.state === 'running' || r.state === 'paused') || null;
  const act = async (fn: () => Promise<any>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      toast(String(e?.message || e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const approve = (trusted: boolean, on: boolean) =>
    trusted &&
    act(async () => {
      const r = await pipes.approve(p.dir, { on });
      if (r.problem) toast(r.problem, 'error');
    });
  const rename = async () => {
    const name = await prompt('Rename the pipeline', 'Name', p.name);
    if (!name || name.trim() === p.name) return;
    await act(async () => {
      const row = await pipes.rename(p.dir, name);
      useTabs.getState().updateTab(tab.id, { path: row.file, name: row.name });
      setDir(row.dir);
    });
  };
  const remove = async () => {
    if ((await ask(`Remove “${p.name}”?`, 'Its folder goes to the Recycle Bin, with its instructions and what was built for it. Its runs stop.', [{ id: 'cancel', label: 'Cancel' }, { id: 'remove', label: 'Remove', primary: true }])) !== 'remove') return;
    await act(async () => {
      await pipes.remove(p.dir);
      useTabs.getState().closeTab(tab.id);
    });
  };

  return (
    <div className="pm" data-testid="pipeline-editor">
      <header className="pm-head">
        <div className="pm-what">
          <h1>{p.name}</h1>
          <p>{p.about}</p>
        </div>
        <div className="pm-actions">
          <SentRunChip name={p.name} />
          {p.approved && p.triggers.length > 0 && (
            <label className="pm-switch">
              <button role="switch" aria-checked={p.on} className={`switch ${p.on ? 'on' : ''}`} onClick={() => act(() => pipes.setOn(p.dir, !p.on))} data-testid="pipeline-switch">
                <span />
              </button>
              {p.on ? (p.nextRun ? `On · next ${whenNext(p.nextRun)}` : 'On') : 'Off'}
            </label>
          )}
          {!p.approved ? (
            <button className="btn primary sm" disabled={busy} onClick={(e) => approve(e.nativeEvent.isTrusted, p.triggers.length > 0)} data-testid="pipeline-approve">
              {p.triggers.length ? 'Approve and turn on' : 'Approve'}
            </button>
          ) : going ? (
            <button className="btn sm" onClick={() => act(() => pipes.stop(going.id))} data-testid="pipeline-stop">
              <Square size={13} /> Stop
            </button>
          ) : (
            <button className="btn primary sm" disabled={busy} onClick={() => act(() => pipes.run(p.dir, tab.id))} data-testid="pipeline-run">
              <Play size={13} /> Run
            </button>
          )}
          <MenuButton
            align="right"
            title="More"
            button={() => (
              <button className="icon-btn" title="More">
                <MoreVertical size={18} />
              </button>
            )}
          >
            {(close) => (
              <>
                {p.approved && <RunOnItems file={p.file} name={p.name} close={close} />}
                {!p.approved && p.triggers.length > 0 && (
                  <button className="menu-item" onClick={(e) => (close(), approve(e.nativeEvent.isTrusted, false))}>
                    Approve, leave off
                  </button>
                )}
                <button className="menu-item" onClick={() => (close(), void api.showInFolder(fileOf(p.dir)))}>
                  <FolderOpen size={16} /> Show its folder
                </button>
                <button className="menu-item" onClick={() => (close(), void rename())}>
                  <Pencil size={16} /> Rename
                </button>
                <button className="menu-item" onClick={() => (close(), void remove())}>
                  <Trash2 size={16} /> Remove
                </button>
              </>
            )}
          </MenuButton>
        </div>
      </header>
      {!p.approved && (
        <div className="pm-note" data-testid="pipeline-needs-approval">
          <p>{p.everApproved ? 'It was changed since you approved it. It runs again once you approve it as it is now.' : 'It runs once you approve it. Read what it does; to change something, say so in its chat.'}</p>
          {p.web && <p data-testid="pipeline-web">Websites: {p.web}.</p>}
          {p.notes.length > 0 && (
            <ul>
              {p.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {p.triggerProblem && <p className="pm-note bad">{p.triggerProblem}</p>}
      <div className="pm-body">
        <div className="pm-main">
          <div className="pm-scroll">
            <MapView p={p} run={run} picked={picked} pick={(id) => setPicked((x) => (x === id ? '' : id))} />
          </div>
          {p.runList.length > 0 && (
            <section className="pm-runs">
              <h2 className="pd-h">Runs</h2>
              <ul>
                {p.runList.slice(0, 12).map((r) => (
                  <li key={r.id}>
                    <button className={`pm-run ${run?.id === r.id ? 'on' : ''}`} onClick={() => setShown(r.id)} data-testid="pipeline-run-row">
                      <span className={`pd-state ${r.state}`}>{STATE_WORDS[r.state]}</span>
                      <span className="pm-run-what">
                        {r.triggerTitle || 'You ran it'}
                        {r.from ? ` · from ${r.from}` : ''}
                        {r.error ? ` · ${r.error}` : ''}
                      </span>
                      <span className="pm-quiet">
                        {ago(r.startedAt)}
                        {took(r) ? ` · ${took(r)}` : ''}
                      </span>
                      <span className="pd-num">{money(r.cost)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        {picked && <StepDetail p={p} id={picked} run={run} />}
      </div>
    </div>
  );
}
