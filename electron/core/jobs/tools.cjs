// The job tools (docs/contracts/stage10.md, section 1): how a chat hands work to a background job and stays free to
// talk, and how a job reports and asks back. Two registry families:
//   "jobs"      for an ordinary chat: job_start, job_send (both always loaded), job_stop, job_status, job_list
//   "job-self"  for a job's own chat ("job:<id>"): job_ask, job_report, job_handoff, job_fail (always loaded),
//               and connect_service (found when needed: a Connect card in the chat that started the job)
// Results are short: what happened and the job's id.
//
// No Electron in here: records(jobs) is handed the job manager (jobs.cjs), so the tests run the tools as they are.
'use strict';
const { jobOfChat } = require('./jobs.cjs');

const chatOf = (ctx) => String(ctx?.chat || ctx?.scope?.chat || ctx?.scope?.tab || '');
/** An ordinary chat with the person in it: not a job's own chat, a pipeline step's hidden chat, an outside app or a limited chat. */
const forChats = (scope) => !!scope?.tab && !scope.none && !scope.only && !scope.outside && !scope.file && !/^(job|pipeline|grade):/.test(String(scope.tab));
const forJobs = (scope) => !!jobOfChat(scope?.tab) && !scope.none;

const ago = (ms, now) => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
};
const k = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
/** A job in one line. */
function line(j, now = Date.now()) {
  const what =
    j.state === 'running'
      ? `running for ${ago(j.startedAt || j.createdAt, now)}${j.waiting ? `, waiting for an answer to “${j.question.text}”` : j.line ? `: ${j.line}` : ''}`
      : j.state === 'queued'
        ? `waiting to start${j.wait?.why ? ` (${j.wait.why})` : ''}`
        : j.state === 'paused'
          ? `paused (${j.pause?.why || 'a limit'})${j.pause?.resumeAt ? `, carries on about ${new Date(j.pause.resumeAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : ''}`
          : j.state === 'done'
            ? `finished ${ago(j.endedAt, now)} ago`
            : j.state === 'failed'
              ? `failed: ${j.error || ''}`
              : 'stopped';
  return `- ${j.id} “${j.title}”: ${what}`;
}

/** The person said to go: what a large job waits for (docs/contracts/stage11.md, "Interview mode"). */
// (And a request that says what to do, “fix the names and make the form update the schedule”, is the person saying go:
// only an idea with nothing asked for yet waits.)
const GO = /\b(build|go|start|begin|do it|do that|make|create|run|yes|yep|yeah|ok|okay|sure|proceed|ship|write|set ?up|implement|let'?s|let’s|sounds good|approved?|continue|carry on|finish|fix|repair|update|change|edit|add|remove|rename|clean ?up|automate|connect|import|convert|move|merge|sort|organi[sz]e|review|check|audit|redo|rewrite|replace|install|publish|send)\b/i;

// A Connect card a job asked for that is still open in the chat (the words of tools/index.cjs for a wait on the person).
const CARD_OPEN = /^The person hasn’t answered yet/;
const CONNECT_WAITS = 2;

function records(jobs, o = {}) {
  const now = o.now || (() => Date.now());
  const connectWaits = new Map(); // job chat and service -> how often its card was waited for
  const chat = [
    {
      id: 'job_start',
      title: 'Start a background job',
      pinned: true,
      effect: 'write-local',
      tags: ['jobs', 'background', 'build', 'agent'],
      description:
        'Hand a piece of real work to a background job, so this chat stays free to talk and plan: building or changing files, a long edit, anything that takes more than a few steps (research has its own: research_start). Gather first: open what the work depends on yourself, so the goal states the facts. Ask the person only what you can’t find out, once, before it starts (a job that stops to ask midway wastes the work); never whether to start. The job is an AI run of its own on the project; it shows in this chat when it starts, asks, and finishes, and you answer the person at once with what you started and what you are still unsure about. The job has not seen this conversation: put everything it needs in `goal` (what to make, where, what done looks like, what must not change, the facts you gathered, and the tools to use: for Google the Google tools, never Kea’s browser). It also reads the project’s brief, so keep the plan there. It works in the project’s own folder: name files by their place in the project, never a folder of your own. Start several when the pieces are independent. Don’t start one for something you can answer or do in a step or two.',
      input_schema: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: 'What to do, complete enough for someone who has not seen this chat' },
          title: { type: 'string', description: 'A few words the person sees ("Build the response sheet")' },
          project: { type: 'string', description: 'Another project by name (default: this chat’s project)' },
          plan: { type: 'string', description: '"brief" (default: the project’s brief goes with it), "none", or a note id that holds the plan' },
          size: { type: 'string', enum: ['small', 'medium', 'large'], description: 'How big the job is: sets its budget (default medium)' },
          priority: { type: 'string', enum: ['high', 'normal', 'low'], description: 'high: the person is waiting for it; low: whenever there is room' },
          easy: { type: 'boolean', description: 'true for simple, mechanical work: it may run on a cheaper model' },
          engine: { type: 'string', description: 'Only when the person asked for a particular AI' },
          model: { type: 'string', description: 'Only when the person asked for a particular model' },
          effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] }
        },
        required: ['goal']
      },
      run(input, ctx) {
        // (Interview mode: a big build starts only when the person said so. What they typed last, themselves; a
        // message Kea sent for them, a button, has none and passes.)
        const typed = input.size === 'large' && o.said ? String(o.said(chatOf(ctx)) || '') : '';
        if (typed && !GO.test(typed)) return { ok: false, text: 'Not started: this is a large job, and the person hasn’t said to build yet. Lay out the plan, ask what is still open, and start it when they say to go ahead.' };
        const j = jobs.start(input, { chat: chatOf(ctx) });
        const fixed = j.goalFixed ? ' Kea changed the goal: it told the job to work Google in Kea’s browser, where Google refuses sign-in, so it now names Kea’s Google tools instead.' : '';
        // (Held back by a limit or by other jobs. One that only waits the moment Kea takes to ask whether the AI it
        // names is still there has started, as far as the chat is concerned.)
        if (j.state === 'queued' && j.wait) return `Job ${j.id} “${j.title}” is waiting to start: ${j.wait?.why || 'other jobs are running'} It starts by itself. Tell the person.${fixed}`;
        return `Started job ${j.id} “${j.title}”. It reports in this chat. Answer the person now; don’t wait for it.${fixed}`;
      }
    },
    {
      id: 'job_send',
      title: 'Tell a job',
      pinned: true,
      effect: 'write-local',
      tags: ['jobs', 'background', 'change', 'answer'],
      description:
        'Pass something the person said on to a job: a change of mind while it runs (it adjusts as it works), their answer to a question the job asked, or more to do for a job that has finished (it goes on in the same conversation). Use their words. restart: true stops what it is doing and begins again from the goal with this as the new direction: only when the change makes the work so far useless.',
      input_schema: { type: 'object', properties: { job: { type: 'string', description: 'The job’s id (j…)' }, message: { type: 'string' }, restart: { type: 'boolean' } }, required: ['job', 'message'] },
      run: (input, ctx) => jobs.send(input.job, input.message, { restart: input.restart === true, chat: chatOf(ctx) })
    },
    {
      id: 'job_stop',
      title: 'Stop a job',
      effect: 'write-local',
      tags: ['jobs', 'background', 'cancel'],
      description: 'Stop a background job. What it already changed stays (the run log can undo it).',
      input_schema: { type: 'object', properties: { job: { type: 'string' } }, required: ['job'] },
      run: (input) => jobs.stop(input.job)
    },
    {
      id: 'job_status',
      title: 'Check a job',
      effect: 'read',
      tags: ['jobs', 'background', 'progress'],
      description: 'Where one background job stands: its state, what it last reported, what it used, its open question, its result and the files it saved, with their full paths.',
      input_schema: { type: 'object', properties: { job: { type: 'string' } }, required: ['job'] },
      run(input) {
        const j = jobs.status(input.job);
        const out = [line(j, now()), `Goal: ${j.goal.length > 400 ? `${j.goal.slice(0, 400)}…` : j.goal}`, `Used ${k(j.used)} of ${k(j.budget)} tokens in ${j.steps} step${j.steps === 1 ? '' : 's'} on ${j.engine}${j.model ? ` (${j.model})` : ''}.${j.note ? ` ${j.note}` : ''}`];
        if (j.lines.length) out.push(`Reported:\n${j.lines.map((l) => `- ${l}`).join('\n')}`);
        if (j.result) out.push(`Result: ${j.result}`);
        if (j.files && j.files.length) out.push(`Files it saved (full paths; open_file or the file tools open them as they are):\n${j.files.map((f) => `- ${f}`).join('\n')}`);
        return out.join('\n');
      }
    },
    {
      id: 'job_list',
      title: 'List the jobs',
      effect: 'read',
      tags: ['jobs', 'background', 'running'],
      description: 'This chat’s background jobs: the ones running, waiting or paused, and those that ended in the last day. all: true lists every chat’s.',
      input_schema: { type: 'object', properties: { all: { type: 'boolean' } } },
      run(input, ctx) {
        const list = jobs.list(input.all === true ? {} : { chat: chatOf(ctx) });
        return list.length ? list.map((j) => line(j, now())).join('\n') : 'No background jobs.';
      }
    }
  ];
  const self = [
    {
      id: 'job_ask',
      title: 'Ask the person',
      pinned: true,
      effect: 'read',
      tags: ['jobs', 'ask', 'person', 'question'],
      description: 'Ask the person one question that only they can answer and that changes the result. It is shown in the chat that started this job; the answer comes back here. It can take a while: if none comes, you are told to go on, and the answer reaches you later as a message. Never for what you can find out or do yourself with a tool.',
      input_schema: { type: 'object', properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' }, description: 'Choices, your recommendation first' } }, required: ['question'] },
      run: (input, ctx) => jobs.ask(chatOf(ctx), input)
    },
    {
      id: 'job_report',
      title: 'Report progress',
      pinned: true,
      effect: 'read',
      tags: ['jobs', 'progress', 'report'],
      description: 'Say where the job is, in one short line the person sees in the chat: what is done ("Draft written: 6 sections"). At real milestones only.',
      input_schema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
      run: (input, ctx) => (jobs.report(chatOf(ctx), input.line) ? 'Noted.' : { ok: false, text: 'Give one short line.' })
    },
    {
      id: 'job_handoff',
      title: 'Leave a note of where the job is',
      pinned: true,
      effect: 'read',
      tags: ['jobs', 'handoff', 'note', 'pause', 'limit'],
      description: 'Leave your own note of where this job is, for when it is paused and carried on: what is done, where it is (file names, note names), and what is next. Kea keeps it and gives it back to you then. When Kea says the AI’s limit is near, and before a long step.',
      input_schema: { type: 'object', properties: { note: { type: 'string', description: 'What is done, where it is, what is next: a few plain lines' } }, required: ['note'] },
      run: (input, ctx) => (jobs.handoff(chatOf(ctx), input.note) ? 'Kept. You get it back when the job carries on.' : { ok: false, text: 'Say what is done, where it is and what is next.' })
    },
    {
      id: 'job_fail',
      title: 'Say the job couldn’t be done',
      pinned: true,
      effect: 'read',
      tags: ['jobs', 'fail', 'failed', 'cannot', 'error', 'stop'],
      description: 'Say that this job could not do its work, so it ends as failed and not as done: something it needs isn’t there or can’t be opened, and every way you tried failed (one failed tool is not that: try another tool, a search for how, the page itself first). Give exactly what failed, what you tried and why it didn’t work, in a sentence or two; the person sees it. Then stop. Not for a job that is partly done: finish what can be done and say in your last message what is left.',
      input_schema: { type: 'object', properties: { reason: { type: 'string', description: 'What failed and why, plainly' } }, required: ['reason'] },
      run: (input, ctx) => (jobs.fail(chatOf(ctx), input.reason) ? 'Noted: this job ends as failed with that reason. Stop here; change nothing more.' : { ok: false, text: 'Say what failed and why, in a sentence or two.' })
    },
    {
      // A job has no chat of its own to show a card in: the card goes to the chat that started it, where the chat's
      // own connect_service (src/lib/askPerson.ts) does the connecting. With nobody there (a pipeline's run, a chat
      // that was closed) nothing is opened and nothing is waited for: the job is told to go another way.
      id: 'connect_service',
      title: 'Connect a service',
      effect: 'read',
      tags: ['connect', 'connection', 'service', 'key', 'sign in', 'google', 'microsoft', 'mcp'],
      description: 'Connect a service this job needs and that isn’t connected: an API key service by its name, an MCP server by its address, Google (service "Google"; with again: true when it is connected but a Google tool says a permission is missing), Microsoft 365. Kea sets it up itself, with one card in the chat that started this job; the person only does what only they can. You get back the connection’s name. When nobody is there (a pipeline’s run), nothing is opened: you are told at once, and go another way.',
      input_schema: {
        type: 'object',
        properties: {
          service: { type: 'string', description: 'The service: its name ("ElevenLabs", "Google", "Microsoft 365") or an MCP server address' },
          why: { type: 'string', description: 'One short line: what it’s for' },
          name: { type: 'string', description: 'Optional: the connection name a step looks for' },
          again: { type: 'boolean', description: 'Google only: ask for every permission again' }
        },
        required: ['service']
      },
      async run(input, ctx) {
        const service = String(input.service || '').trim();
        if (!service) return { ok: false, text: 'Say which service to connect.' };
        const jobChat = chatOf(ctx);
        // (A job started by a job: the card goes to the chat the person is in.)
        let parent = jobs.parentOf(jobChat);
        for (let i = 0; i < 5 && jobOfChat(parent); i++) parent = jobs.parentOf(parent);
        const nobody = { ok: false, text: `Nobody is at Kea to connect ${service} now, so nothing was opened and nothing waits. Go another way first: a connection Kea already has that reaches the same thing (find_tools), the service’s public pages in Kea’s browser (browser_open) or with read_site, a search for another source. If the work can’t be done without ${service}, say so with job_fail and name the connection: the person connects it once in a chat, and this runs again.` };
        const there = !!parent && !jobOfChat(parent) && jobs.kindOf(jobChat) !== 'pipeline' && typeof ctx.person === 'function' && ctx.person() === true && typeof ctx.call === 'function';
        if (!there) return nobody;
        const args = { action: 'connect', service, ...(input.why ? { why: String(input.why) } : {}), ...(input.name ? { name: String(input.name) } : {}), ...(input.again === true ? { again: true } : {}) };
        const out = await ctx.call('connect_service', args, { tab: parent });
        if (out && out.ok === false && /no tool called/i.test(String(out.text || ''))) return nobody;
        const key = `${jobChat}\n${service.toLowerCase()}`;
        if (out && out.ok !== false && CARD_OPEN.test(String(out.text || ''))) {
          // (The card is open in the chat and nobody has finished it: the job waits for it twice, then goes on.)
          const n = (connectWaits.get(key) || 0) + 1;
          connectWaits.set(key, n);
          if (n >= CONNECT_WAITS) return `${service} isn’t connected yet: its card is open in the chat and nobody has finished it. Stop waiting for it and go another way now (a connection Kea already has, the service’s public pages in Kea’s browser, a search for another source); do the parts that don’t need it, and say in your result what still does. Call this again later only if nothing else is left.`;
          return `${service} isn’t connected yet: its card is open in the chat. Do what doesn’t depend on it meanwhile; call this again, with the same input, to see how it went.`;
        }
        connectWaits.delete(key);
        return out;
      }
    }
  ];
  return { chat, self };
}

module.exports = { records, forChats, forJobs, line };
