import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CH, type AuthState, type ChatEvent, type PlannerApi, type SyncStatus, type UpdateStatus, type VaultChange } from '../shared/api';

/** renderer에 노출하는 유일한 통로. Node API는 직접 노출하지 않는다. */

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: PlannerApi = {
  getState: () => ipcRenderer.invoke(CH.getState),
  chooseVault: () => ipcRenderer.invoke(CH.chooseVault),
  showVault: () => ipcRenderer.invoke(CH.showVault),
  onVaultOpened: (cb) => subscribe<null>(CH.vaultOpened, cb),
  query: (name, ...args) => ipcRenderer.invoke(CH.query, name, args),
  op: (name, ...args) => ipcRenderer.invoke(CH.op, name, args),
  undo: (id) => ipcRenderer.invoke(CH.undo, id),
  onVaultChanged: (cb) => subscribe<VaultChange>(CH.vaultChanged, cb),
  chatSend: (text, mode) => ipcRenderer.invoke(CH.chatSend, text, mode),
  chatCancel: () => ipcRenderer.invoke(CH.chatCancel),
  chatReset: () => ipcRenderer.invoke(CH.chatReset),
  onChatEvent: (cb) => subscribe<ChatEvent>(CH.chatEvent, cb),
  getUsage: () => ipcRenderer.invoke(CH.getUsage),
  openClaudeLogin: () => ipcRenderer.invoke(CH.openClaudeLogin),
  recheckClaude: () => ipcRenderer.invoke(CH.recheckClaude),
  getLayout: () => ipcRenderer.invoke(CH.getLayout),
  saveLayout: (layout) => ipcRenderer.invoke(CH.saveLayout, layout),
  getPrefs: () => ipcRenderer.invoke(CH.getPrefs),
  setPrefs: (patch) => ipcRenderer.invoke(CH.setPrefs, patch),
  getWeather: (force) => ipcRenderer.invoke(CH.getWeather, force),
  previewAlert: () => ipcRenderer.invoke(CH.previewAlert),
  getAuth: () => ipcRenderer.invoke(CH.getAuth),
  signIn: () => ipcRenderer.invoke(CH.signIn),
  signOut: () => ipcRenderer.invoke(CH.signOut),
  deleteAccount: () => ipcRenderer.invoke(CH.deleteAccount),
  getSync: () => ipcRenderer.invoke(CH.getSync),
  syncNow: () => ipcRenderer.invoke(CH.syncNow),
  syncThisVault: () => ipcRenderer.invoke(CH.syncThisVault),
  onSyncChanged: (cb) => subscribe<SyncStatus | null>(CH.syncChanged, cb),
  getUpdate: () => ipcRenderer.invoke(CH.getUpdate),
  installUpdate: () => ipcRenderer.invoke(CH.installUpdate),
  onUpdateChanged: (cb) => subscribe<UpdateStatus>(CH.updateChanged, cb),
  onAuthChanged: (cb) => subscribe<AuthState>(CH.authChanged, cb),
};

contextBridge.exposeInMainWorld('planner', api);
