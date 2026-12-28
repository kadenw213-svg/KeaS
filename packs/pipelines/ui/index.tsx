// The Pipelines pack's window entry (docs/contracts/stage12.md): the Pipelines screen (the dashboard), a pipeline's
// map (the editor for pipeline.keapipe, and for an older .keaflow file, which it converts), the approve card in the
// chat, and its Settings page. (The Pipelines tab on a workspace's bar is the core's: it shows while this pack's
// `studio` screen is here.) Runs happen in main; nothing here starts or runs one by itself.
import { lazy } from 'react';
import { definePack, live } from '../../../src/core/packs/api/pack';
import { pipelines as settingsSection } from './settings';
import { pipes } from './api';

const Dashboard = lazy(() => import('./Dashboard').then((m) => ({ default: m.Dashboard })));
const PipelineMap = lazy(() => import('./PipelineMap'));

export default definePack({
  id: 'pipelines',
  screens: { studio: Dashboard },
  editors: { flow: PipelineMap },
  // (The workspace bar is always above the Pipelines screen.)
  framed: live(() => true, () => () => {}),
  // (Under the Pipelines screen, what is typed starts an ordinary chat: the AI designs the pipeline with the person there.)
  asks: { studio: { placeholder: 'Describe what to automate, for example “each Monday, gather the week’s news on a topic and save it in a document”' } },
  settings: [{ ...settingsSection, after: 'code' }],
  parts: {
    // Settings → Pipelines, under its settings: the PCs that run pipelines, the trigger log, models on this PC.
    'settings.pipelines': lazy(() => import('./settings/PipelinesPanel').then((m) => ({ default: m.PipelinesPanel }))),
    // In a chat: the pipeline the AI saved, approved only by the person's click.
    'chat.start': lazy(() => import('./ApproveCard').then((m) => ({ default: m.ApproveCard })))
  },
  start() {
    // A pipeline the AI saved gets its approve card in the chat it was designed in.
    return pipes.on((ev) => {
      if (ev.type === 'saved' && ev.chat) void import('./ApproveCard').then((m) => m.showApproveCard(ev.chat, ev.row));
    });
  }
});
