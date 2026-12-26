// Part of window.api, the page's side of Kea's IPC (scripts/preload.cjs joins every *.preload.cjs into electron/preload.cjs).
module.exports = ({ ipcRenderer }) => ({
  // The vault (electron/core/vault/index.cjs, docs/contracts/stage6.md): a project's brief, notes and attached context,
  // what Kea knows about the person, site and app memory. One channel; the answer is { ok, value } or { ok: false, error }.
  vault: (op, args) => ipcRenderer.invoke('vault:op', op, args),
  // Link cards (electron/core/vault/linkCards.cjs): what a link or file in the message box is, and its text when the
  // message is sent. One channel, the same answer shape.
  links: (op, args) => ipcRenderer.invoke('links:op', op, args),
  // { type: 'changed', project, what, id? } | { type: 'filed', chat, filing }. Returns a function that stops listening.
  onVault: (cb) => {
    const fn = (_e, ev) => cb(ev);
    ipcRenderer.on('vault:event', fn);
    return () => ipcRenderer.removeListener('vault:event', fn);
  }
});
