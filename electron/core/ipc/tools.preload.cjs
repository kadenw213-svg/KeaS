// Part of window.api, the page's side of Kea's IPC (scripts/preload.cjs joins every *.preload.cjs into electron/preload.cjs).
module.exports = ({ ipcRenderer }) => {
  const on = (channel) => (cb) => {
    const h = (_e, msg) => cb(msg);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  };
  return {
    // Kea's tools (electron/core/tools/index.cjs; docs/contracts/stage2.md): the one registry and gate, from the page.
    tools: {
      list: (scope, opts) => ipcRenderer.invoke('tools:list', scope, opts),
      find: (scope, query) => ipcRenderer.invoke('tools:find', scope, query),
      call: (scope, name, input, opts) => ipcRenderer.invoke('tools:call', scope, name, input, opts),
      stop: (call) => ipcRenderer.invoke('tools:stop', call),
      stats: (chat, since) => ipcRenderer.invoke('tools:stats', chat, since),
      approve: (callId, a) => ipcRenderer.invoke('tools:approve', callId, a),
      // The page's half of the tools that run here (src/core/tools/host.ts).
      onWindowRequest: on('tools:window:req'),
      onWindowStop: on('tools:window:stop'),
      windowRespond: (callId, result) => ipcRenderer.send('tools:window:res', { callId, ...result }),
      windowReady: () => ipcRenderer.send('tools:window:ready'),
      // The gate's question, shown in the chat it is about.
      onAsk: on('tools:ask'),
      answer: (askId, allow) => ipcRenderer.send('tools:answer', { askId, allow }),
      // What the person typed in a chat themselves ('' for a message Kea sent on its own): the gate lets a send,
      // post or delete that message clearly asked for run without a question.
      said: (chat, text) => ipcRenderer.send('tools:said', { chat, text }),
      outside: (chat) => ipcRenderer.invoke('tools:outside', chat)
    },
    // A conversation turn on an engine (electron/core/engine/adapter.cjs).
    aiEngine: {
      capabilities: () => ipcRenderer.invoke('aiEngine:capabilities'),
      list: (only) => ipcRenderer.invoke('aiEngine:list', only),
      run: (runId, spec) => ipcRenderer.invoke('aiEngine:run', runId, spec),
      stop: (runId) => ipcRenderer.invoke('aiEngine:stop', runId),
      send: (runId, content) => ipcRenderer.invoke('aiEngine:send', runId, content),
      onEvent: on('aiEngine:event'),
      // Kea's included AI refused something the person asked for: the offer to set an AI of their own up.
      onNeedsSetup: on('aiEngine:needs-setup')
    }
  };
};
