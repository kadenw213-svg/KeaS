// Part of window.api, the page's side of Kea's IPC (scripts/preload.cjs joins every *.preload.cjs into electron/preload.cjs).
module.exports = ({ ipcRenderer }) => ({
  // A call with Claude (electron/core/voice/index.cjs, docs/contracts/stage19.md): the call runs in the main process;
  // the key and the buttons in Kea's other windows ask this window to start one, because it knows what is in front.
  voice: {
    hello: () => ipcRenderer.invoke('voice:hello'),
    front: () => ipcRenderer.invoke('voice:front'),
    callStart: (spec) => ipcRenderer.invoke('voice:call-start', spec),
    callHangUp: () => ipcRenderer.invoke('voice:call-hangup'),
    callMute: () => ipcRenderer.invoke('voice:call-mute'),
    callAnswer: (id, how) => ipcRenderer.invoke('voice:call-answer', id, how),
    onCall: (cb) => {
      const fn = (_e, ev) => cb(ev);
      ipcRenderer.on('voice:call', fn);
      return () => ipcRenderer.removeListener('voice:call', fn);
    },
    onCmd: (cb) => {
      const fn = (_e, cmd) => cb(cmd);
      ipcRenderer.on('voice:cmd', fn);
      return () => ipcRenderer.removeListener('voice:cmd', fn);
    }
  }
});
