// Updates: this Kea’s version, checking, downloading and installing (electron/core/app/updates.cjs,
// electron/core/account/updateHealth.cjs).
/** electron/core/account/updateHealth.cjs: Kea's own update checks, and what the servers say about versions. Times are ms. */
export interface UpdateHealth {
  version: string;
  lastCheckAt: number | null;
  lastOkAt: number | null;
  /** Checks failed in a row (0 after one works). */
  failures: number;
  lastError: string | null;
  /** A newer version found (and since when), and one downloaded and waiting to install (since when). */
  available: { version: string; at: number } | null;
  downloaded: { version: string; at: number } | null;
  /** Kea started the installer for this version and is still older than it. Older builds of the bridge don't say. */
  installFailed?: { version: string; at: number } | null;
  /** The newest Kea a server knows of, when it's newer than this one (from: 'account' or 'org:<address>'). */
  latest: { version: string; from: string; at: number } | null;
  /** A server turned this Kea away as too old (426). */
  tooOld: { error: string; minVersion: string | null; updateUrl: string | null; from: string; at: number } | null;
  canSelfUpdate?: boolean;
  packaged?: boolean;
}
export interface UpdateState {
  /** manual: this copy can't update itself (portable or unzipped); a new version comes from the installer. */
  status: 'idle' | 'checking' | 'available' | 'latest' | 'downloading' | 'ready' | 'error' | 'dev' | 'manual';
  version?: string;
  percent?: number;
  message?: string;
  notes?: string;
  /** The update that was "ready" isn't held any more (its file is gone or damaged): "Restart to update" goes away. */
  gone?: boolean;
}

/** This module’s part of window.api. */
export interface UpdatesPart {
  getVersion(): Promise<string>;
  checkForUpdates(): Promise<{ status: string; message?: string }>;
  /** The updater's last state (a downloaded update is always "ready"), for a window opened after it spoke. */
  updateStatus(): Promise<UpdateState>;
  /** Whether Kea is staying up to date (electron/core/account/updateHealth.cjs); older builds of the bridge don't have it. */
  updateHealth?(): Promise<UpdateHealth>;
  onUpdateHealth?(cb: (h: UpdateHealth) => void): () => void;
  downloadUpdate(): Promise<boolean>;
  installUpdate(): void;
  onUpdateState(cb: (s: UpdateState) => void): () => void;
}
