export type InternalPage =
  | "newtab"
  | "settings"
  | "history"
  | "downloads"
  | "bookmarks"
  | "about"
  | "profiles";
export interface TabState {
  id: string;
  url: string;
  title: string;
  favicon: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  audible: boolean;
  muted: boolean;
  pinned: boolean;
  zoom: number;
  temporary: boolean;
  sleeping: boolean;
  neverSleep: boolean;
  error?: { code: string; description: string };
  security: "internal" | "https" | "http" | "pending" | "error";
}
export interface Bookmark {
  id: string;
  title: string;
  url: string;
  folderId: string | null;
  createdAt: number;
}
export interface BookmarkFolder {
  id: string;
  title: string;
}
export interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  timestamp: number;
  visitCount: number;
  typed: boolean;
}
export interface Shortcut {
  id: string;
  title: string;
  url: string;
}
export interface Settings {
  startup: "newtab" | "restore" | "specific";
  startupPages: string[];
  homepage: string;
  showBookmarksBar: boolean;
  uiScale: number;
  compactTabs: boolean;
  beveledCorners: boolean;
  searchEngine: "google" | "duckduckgo" | "bing" | "custom";
  customSearchUrl: string;
  downloadPath: string;
  askDownloadLocation: boolean;
  hardwareAcceleration: boolean;
  tabSleep: boolean;
  sleepMinutes: 0 | 15 | 30 | 60;
}
export interface DownloadState {
  id: string;
  name: string;
  url: string;
  path: string;
  received: number;
  total: number;
  speed: number;
  state: "progressing" | "completed" | "cancelled" | "interrupted";
  paused: boolean;
  canResume: boolean;
  startedAt: number;
  private: boolean;
  temporary?: boolean;
  tabId?: string;
  engine?: "yt-dlp";
  format?: string;
  error?: string;
}
export interface PermissionRecord {
  origin: string;
  permission: string;
  decision: "allow" | "block";
}
export interface VideoResource {
  id: string;
  url: string;
  title: string;
  detail: string;
  engine?: "yt-dlp";
  format?: string;
}
export interface PermissionPrompt {
  id: string;
  origin: string;
  permission: string;
  details: string;
  canRemember: boolean;
  sources?: { id: string; name: string }[];
}
export interface SavedTab {
  neverSleep?: boolean;
  url: string;
  pinned: boolean;
  muted?: boolean;
}
export interface SavedWindow {
  tabs: SavedTab[];
  activeIndex: number;
  bounds?: { x: number; y: number; width: number; height: number };
  maximized?: boolean;
}
export interface RecordingState {
  phase: "idle" | "starting" | "recording" | "saving";
  id?: string;
  path?: string;
  startedAt?: number;
}
export interface RecordingFrame {
  width: number;
  height: number;
  data: Uint8Array;
}
export type BlockerMode = "off" | "balanced" | "strict";
export interface BlockerPreferences {
  mode: BlockerMode;
  easyList: boolean;
  easyPrivacy: boolean;
  exceptions: string[];
}
export interface BlockerState extends BlockerPreferences {
  active: boolean;
  site: string;
  siteDisabled: boolean;
  local: boolean;
  ready: boolean;
  ads: number;
  trackers: number;
  total: number;
  lastUpdate: number;
  updating: boolean;
  message: string;
}
export interface BrowserState {
  windowId: number;
  private: boolean;
  tabs: TabState[];
  activeTabId: string;
  fullscreen: boolean;
  maximized: boolean;
  settings: Settings;
  bookmarks: Bookmark[];
  folders: BookmarkFolder[];
  history: HistoryEntry[];
  shortcuts: Shortcut[];
  downloads: DownloadState[];
  permissions: PermissionRecord[];
  permissionPrompt?: PermissionPrompt;
  find: { visible: boolean; query: string; active: number; matches: number };
  defaultBrowser: boolean;
  version: string;
  electronVersion: string;
  chromiumVersion: string;
  notice?: string;
  favicons: Record<string, string>;
  profiles: {
    currentId: string;
    currentName: string;
    available: { id: string; username: string; protected: boolean }[];
  };
  recording: RecordingState;
  videoTools: { updating: boolean; message: string };
  video: { visible: boolean; resources: VideoResource[]; message: string };
  blocker: BlockerState;
}
export interface ActionPayloads {
  "state:get": undefined;
  "tab:new": { url?: string; background?: boolean; temporary?: boolean };
  "tab:temp": { id: string };
  "tab:sleep": { id: string };
  "tab:wake": { id: string };
  "tab:never-sleep": { id: string };
  "tab:close": { id: string };
  "tab:activate": { id: string };
  "tab:duplicate": { id: string };
  "tab:pin": { id: string };
  "tab:mute": { id: string };
  "tab:move": { id: string; index: number };
  "tab:reopen": undefined;
  navigate: { input: string };
  back: undefined;
  forward: undefined;
  reload: { hard?: boolean };
  stop: undefined;
  home: undefined;
  "window:new": { private?: boolean; url?: string };
  "window:minimize": undefined;
  "window:maximize": undefined;
  "window:close": undefined;
  fullscreen: undefined;
  exit: undefined;
  layout: { top: number };
  "focus:page": undefined;
  "bookmark:toggle": undefined;
  "bookmark:save": {
    id?: string;
    title: string;
    url: string;
    folderId: string | null;
  };
  "bookmark:remove": { id: string };
  "folder:save": { id?: string; title: string };
  "folder:remove": { id: string };
  "folder:open": { id: string };
  "history:remove": { ids: string[] };
  "data:clear": {
    history: boolean;
    cookies: boolean;
    cache: boolean;
    permissions: boolean;
  };
  "shortcut:save": { id?: string; title: string; url: string };
  "shortcut:remove": { id: string };
  "shortcut:move": { id: string; index: number };
  "settings:save": Partial<Settings>;
  "downloads:choose-path": undefined;
  "download:action": {
    id: string;
    action: "pause" | "resume" | "cancel" | "retry" | "open" | "reveal";
  };
  "downloads:clear": undefined;
  "permission:reply": {
    id: string;
    allow: boolean;
    remember: boolean;
    sourceId?: string;
  };
  "permission:remove": { origin: string; permission: string };
  "find:show": undefined;
  "find:query": {
    query: string;
    forward: boolean;
    next: boolean;
    matchCase: boolean;
  };
  "find:close": undefined;
  zoom: { direction: "in" | "out" | "reset" };
  print: undefined;
  devtools: undefined;
  source: undefined;
  "save-page": undefined;
  "default:set": undefined;
  "default:check": undefined;
  "tab:context": { id: string };
  "profiles:refresh": undefined;
  "profiles:create": { username: string; password: string };
  "profiles:open": { id: string; password: string };
  "profiles:delete": { id: string; password: string };
  "profiles:logout": undefined;
  "recording:prepare": undefined;
  "recording:native-start": { id: string };
  "recording:native-stop": { id: string };
  "recording:begin": { id: string };
  "recording:frame": { id: string };
  "recording:chunk": { id: string; data: Uint8Array };
  "recording:finish": { id: string; error?: string };
  "recording:reveal": undefined;
  "video:helper-update": undefined;
  "video:inspect": undefined;
  "video:close": undefined;
  "video:download": { id: string };
  "blocker:configure": { mode?: BlockerMode; easyList?: boolean; easyPrivacy?: boolean };
  "blocker:site": { disabled: boolean };
  "blocker:remove-exception": { hostname: string };
  "blocker:update": undefined;
}
export type Action = keyof ActionPayloads;
export interface PixelAPI {
  invoke<K extends Action>(
    action: K,
    payload?: ActionPayloads[K],
  ): Promise<unknown>;
  onState(callback: (state: BrowserState) => void): () => void;
  onEvent(
    callback: (event: {
      type: "focus-address" | "focus-find" | "notice" | "stop-recording";
      message?: string;
    }) => void,
  ): () => void;
}
declare global {
  interface Window {
    pixel: PixelAPI;
  }
}
