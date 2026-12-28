// Voice typing's ears (docs/contracts/stage19.md): the microphone, split into phrases at natural pauses, each turned
// into text on this PC by Whisper in a worker (src/lib/speechWorker.ts). Nothing is uploaded. What was heard goes to
// whoever listens with onHeard, in the order it was said. (A call with Claude has nothing to do with this: Claude
// Code opens the microphone itself.)
import { api } from '../../lib/api';
import { setting } from '../settings';
import { voice } from './store';

export interface Heard {
  text: string;
  seconds: number;
}

const SR = 16000;
const FRAME = 512; // 32 ms
let worker: Worker | null = null;
let workerRepo = '';
let workerReady: Promise<void> | null = null;
let stream: MediaStream | null = null;
let ctx: AudioContext | null = null;
let proc: ScriptProcessorNode | null = null;
let opening: Promise<'ok' | 'setup' | 'error'> | null = null;
let inSpeech = false;
let resetPhrase = () => {};
let seq = 0;
let nextOut = 0;
const results = new Map<number, Heard | null>();
const pending = new Map<number, (text: string) => void>();
let heard: (h: Heard) => void = () => {};
let idle: () => void = () => {};
// A stand-in for the microphone and the speech model (tests, the walk): nothing is recorded and nothing is loaded;
// what "was said" is given with __keaVoice.say().
let standIn = false;
let standInOpen = false;

/** Who gets what was heard. */
export const onHeard = (fn: (h: Heard) => void) => void (heard = fn);
/** Called when voice was on and nothing was said for the time set in Settings. */
export const onIdle = (fn: () => void) => void (idle = fn);
export const setStandIn = (on: boolean) => void (standIn = on);
export const isStandIn = () => standIn;
export const micOpen = () => (standIn ? standInOpen : !!proc);

const modelId = () => String(setting('voice.model') || 'base');
const currentModel = () => voice().models.find((m) => m.id === modelId());

export async function refreshVoiceModels() {
  const models = await api.speech.state();
  voice().set({ models });
  return models;
}

/** The status the buttons show, from what the microphone is doing. */
function show(extra: { level?: number } = {}) {
  const s = voice();
  if (s.status === 'setup' || s.status === 'error' || s.status === 'loading') return;
  const status = !micOpen() ? 'off' : inSpeech ? 'hearing' : 'listening';
  const level = extra.level ?? s.level;
  if (s.status !== status || Math.abs(s.level - level) > 0.005) s.set({ status, level: micOpen() ? level : 0 });
}

function getWorker(repo: string): Promise<void> {
  if (worker && workerRepo === repo && workerReady) return workerReady;
  worker?.terminate();
  worker = new Worker(new URL('../../lib/speechWorker.ts', import.meta.url), { type: 'module' });
  workerRepo = repo;
  const w = worker;
  workerReady = new Promise<void>((resolve, reject) => {
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') voice().set({ loadProgress: m.progress });
      else if (m.type === 'loaded') resolve();
      else if (m.type === 'result') {
        pending.get(m.id)?.(m.text);
        pending.delete(m.id);
      } else if (m.type === 'error') {
        if (m.id == null) reject(new Error(m.message));
        else {
          console.warn('voice', m.message);
          pending.get(m.id)?.('');
          pending.delete(m.id);
        }
      }
    };
    w.onerror = (e) => reject(new Error(e.message || 'The speech engine failed to start.'));
  });
  workerReady.catch(() => {
    worker?.terminate();
    worker = null;
    workerReady = null;
  });
  w.postMessage({ type: 'load', repo });
  return workerReady;
}

/** Results can finish out of order; they are handed on in the order they were said. */
function flush() {
  while (results.has(nextOut)) {
    const r = results.get(nextOut);
    results.delete(nextOut);
    nextOut++;
    if (r && r.text.trim()) heard(r);
  }
}

function transcribe(audio: Float32Array) {
  const id = seq++;
  const m = currentModel();
  const seconds = audio.length / SR;
  voice().set({ busy: voice().busy + 1 });
  pending.set(id, (text) => {
    voice().set({ busy: Math.max(0, voice().busy - 1) });
    results.set(id, { text, seconds });
    flush();
  });
  worker!.postMessage({ type: 'transcribe', id, audio, englishOnly: !!m?.englishOnly, language: String(setting('voice.language') || 'auto') }, [audio.buffer]);
}

const join = (bufs: Float32Array[]) => {
  const out = new Float32Array(bufs.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const b of bufs) {
    out.set(b, o);
    o += b.length;
  }
  return out;
};

const micError = (err: any) =>
  /Permission|NotAllowed/i.test(err?.name + err?.message)
    ? 'Kea isn’t allowed to use the microphone. Turn on Windows Settings → Privacy & security → Microphone → "Let desktop apps access your microphone".'
    : /NotFound|Overconstrained/i.test(err?.name + err?.message)
      ? 'No microphone was found. Plug one in, or pick another one in Settings → Voice.'
      : err?.message || String(err);

/**
 * Start hearing: load the speech model and open the microphone. → 'setup' when the model isn't downloaded yet (the
 * card offers it), 'error' with the reason in the store, 'ok'.
 */
export function openMic(): Promise<'ok' | 'setup' | 'error'> {
  if (micOpen()) return Promise.resolve('ok');
  return (opening ||= open().finally(() => (opening = null)));
}
async function open(): Promise<'ok' | 'setup' | 'error'> {
  const st = voice();
  if (standIn) {
    standInOpen = true;
    st.set({ status: 'listening', error: '' });
    return 'ok';
  }
  st.set({ error: '' });
  const models = await refreshVoiceModels();
  const m = models.find((x) => x.id === modelId());
  if (!m?.installed) {
    st.set({ status: 'setup' });
    return 'setup';
  }
  try {
    st.set({ status: 'loading', loadProgress: 0 });
    await getWorker(m.repo);
    const dev = String(setting('voice.mic') || '');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: dev ? { exact: dev } : undefined, channelCount: 1, echoCancellation: true, noiseSuppression: setting('voice.noiseSuppression') !== false, autoGainControl: true }
    });
  } catch (err: any) {
    st.set({ status: 'error', error: micError(err) });
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    return 'error';
  }
  ctx = new AudioContext({ sampleRate: SR });
  const src = ctx.createMediaStreamSource(stream);
  proc = ctx.createScriptProcessor(2048, 1, 1);
  src.connect(proc);
  proc.connect(ctx.destination);

  const pauseMs = Math.max(200, Number(setting('voice.pause')) || 700);
  const maxSecs = Math.max(5, Number(setting('voice.maxPhrase')) || 20);
  const sensitivity = Math.max(1, Math.min(10, Number(setting('voice.sensitivity')) || 5));
  const idleStop = Math.max(0, Number(setting('voice.idleStop') ?? 0) || 0);
  let floor = 0.003;
  let silentFrames = 0;
  let speechFrames = 0;
  let lastSpeech = performance.now();
  const pre: Float32Array[] = [];
  let buf: Float32Array[] = [];
  resetPhrase = () => {
    buf = [];
    inSpeech = false;
    silentFrames = 0;
    speechFrames = 0;
  };
  const endPhrase = () => {
    // Ignore clicks and coughs: at least ~0.3 s of speech.
    if (speechFrames >= 9) transcribe(join(buf));
    resetPhrase();
  };
  resetPhrase();
  proc.onaudioprocess = (e) => {
    const data = e.inputBuffer.getChannelData(0);
    let peak = 0;
    for (let off = 0; off < data.length; off += FRAME) {
      const f = data.slice(off, off + FRAME);
      let sum = 0;
      for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
      const rms = Math.sqrt(sum / f.length);
      peak = Math.max(peak, rms);
      pre.push(f);
      if (pre.length > 10) pre.shift(); // ~0.3 s of lead-in
      // Track background noise slowly; speech is a few times louder than it.
      if (!inSpeech) floor = floor * 0.97 + Math.min(rms, floor * 3) * 0.03;
      const thr = Math.max(0.004 + (10 - sensitivity) * 0.0025, floor * (1.5 + (10 - sensitivity) * 0.25));
      if (rms > thr) {
        lastSpeech = performance.now();
        if (!inSpeech) {
          inSpeech = true;
          buf = pre.slice(0, -1); // keep the start of the first word
        }
        speechFrames++;
        silentFrames = 0;
      } else if (inSpeech) silentFrames++;
      if (inSpeech) {
        buf.push(f);
        if ((silentFrames * FRAME * 1000) / SR >= pauseMs || (buf.length * FRAME) / SR >= maxSecs) endPhrase();
      }
    }
    show({ level: Math.min(1, peak * 12) });
    if (idleStop > 0 && performance.now() - lastSpeech > idleStop * 1000) idle();
  };
  st.set({ status: 'listening' });
  show();
  return 'ok';
}

/** Stop hearing. The speech model stays loaded for a while, so the next start is quick. */
export function closeMic() {
  standInOpen = false;
  proc?.disconnect();
  if (proc) proc.onaudioprocess = null;
  proc = null;
  ctx?.close().catch(() => {});
  ctx = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  inSpeech = false;
  resetPhrase();
  const s = voice();
  if (s.status !== 'error' && s.status !== 'setup') s.set({ status: 'off', level: 0 });
  // Free the model's memory a while after the last use.
  setTimeout(() => {
    if (!micOpen() && !opening && !pending.size) {
      worker?.terminate();
      worker = null;
      workerReady = null;
    }
  }, 120000);
}

/** Turn audio (16 kHz, one channel) into text with the chosen speech model, as if it had been said. */
export async function hearAudio(audio: Float32Array): Promise<string> {
  const models = await refreshVoiceModels();
  const m = models.find((x) => x.id === modelId());
  if (!m?.installed) throw new Error('The speech model isn’t downloaded.');
  await getWorker(m.repo);
  const seconds = audio.length / SR;
  return new Promise((resolve) => {
    // Negative ids keep these out of the said-in-order queue.
    const id = -1 - Math.floor(Math.random() * 1e9);
    pending.set(id, (text) => {
      if (text.trim()) heard({ text, seconds });
      resolve(text);
    });
    worker!.postMessage({ type: 'transcribe', id, audio, englishOnly: m.englishOnly, language: 'auto' }, [audio.buffer]);
  });
}

/** The stand-in's way in: this was said. */
export const hearText = (text: string, seconds = 4) => heard({ text, seconds });
