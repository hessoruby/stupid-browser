import { desktopCapturer, webContents } from "electron";
import { randomUUID } from "node:crypto";
import type { Store } from "../storage/store";
import type { ActionPayloads, PermissionPrompt } from "../../shared/types";
import { permissionKeys, permissionOrigin } from "./policy";
interface Pending {
  wc: Electron.WebContents;
  origin: string;
  keys: string[];
  prompt: PermissionPrompt;
  privateMode: boolean;
  valid: () => boolean;
  decide: (allow: boolean, source?: string) => void;
  timer: NodeJS.Timeout;
}
export class PermissionManager {
  private capture = new Map<number, { session: Electron.Session; origin: string }>();
  busy(id: number): boolean {
    return [...this.pending.values()].some((p) => p.wc.id === id);
  }
  sharing(id: number): boolean {
    return this.capture.has(id);
  }
  private pending = new Map<string, Pending>();
  private attached = new WeakSet<Electron.Session>();
  private temporary = new WeakMap<Electron.Session, Map<string, boolean>>();
  constructor(
    private store: Store,
    private prompt: (
      wc: Electron.WebContents,
      prompt: PermissionPrompt | undefined,
    ) => void,
    private accepts: (wc: Electron.WebContents) => boolean = () => true,
  ) {}
  private context(wc: Electron.WebContents, requestingUrl: string, isMainFrame: boolean, requestingFrame?: Electron.WebFrameMain): (() => boolean) | undefined {
    try {
      if (wc.isDestroyed() || !this.accepts(wc) || !permissionOrigin(requestingUrl)) return;
      const topURL = wc.getURL();
      const main = wc.mainFrame;
      const candidates = isMainFrame ? [main] : main.framesInSubtree.filter(frame => frame !== main);
      const matching = candidates.filter(frame => frame.url === requestingUrl && (!requestingFrame || frame === requestingFrame));
      if (matching.length !== 1) return;
      const frame = matching[0];
      return () => {
        try {
          return !wc.isDestroyed() && this.accepts(wc) && wc.getURL() === topURL &&
            !frame.detached && !frame.isDestroyed?.() && frame.url === requestingUrl &&
            (isMainFrame ? wc.mainFrame === frame : wc.mainFrame.framesInSubtree.includes(frame));
        } catch { return false; }
      };
    } catch { return; }
  }
  private key(origin: string, permission: string): string {
    return JSON.stringify([origin, permission]);
  }
  private decision(
    ses: Electron.Session,
    origin: string,
    key: string,
    privateMode: boolean,
  ): boolean | undefined {
    const temporary = this.temporary.get(ses)?.get(this.key(origin, key));
    if (temporary !== undefined) return temporary;
    if (privateMode) return undefined;
    const record = this.store.permissions.find(
      (p) => p.origin === origin && p.permission === key,
    );
    return record ? record.decision === "allow" : undefined;
  }
  attach(ses: Electron.Session, privateMode: boolean): void {
    if (this.attached.has(ses)) return;
    this.attached.add(ses);
    this.temporary.set(ses, new Map());
    ses.setPermissionCheckHandler(
      (wc, permission, requestingOrigin, details) => {
        const origin = permissionOrigin(details.securityOrigin || details.requestingUrl || requestingOrigin);
        const keys = permissionKeys(permission, details);
        const allowed =
          !!origin &&
          keys.length > 0 &&
          keys.every(
            (key) => this.decision(ses, origin, key, privateMode) === true,
          ) &&
          (!wc || (!wc.isDestroyed() && this.accepts(wc)));
        if (
          allowed &&
          wc &&
          keys.some((key) =>
            ["microphone", "camera", "display-capture"].includes(key),
          )
        )
          this.capture.set(wc.id, { session: ses, origin: origin! });
        return allowed;
      },
    );
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const requestingUrl = details.requestingUrl;
      const origin = permissionOrigin(requestingUrl);
      const valid = this.context(wc, requestingUrl, details.isMainFrame);
      const keys = permissionKeys(permission, {
        mediaTypes: "mediaTypes" in details ? details.mediaTypes : undefined,
      });
      if (!origin || !keys.length || !valid?.() || wc.session !== ses) return callback(false);
      const decisions = keys.map((k) =>
        this.decision(ses, origin, k, privateMode),
      );
      if (decisions.includes(false)) return callback(false);
      if (decisions.every((d) => d === true)) {
        if (
          keys.some((k) =>
            ["microphone", "camera", "display-capture"].includes(k),
          )
        )
          this.capture.set(wc.id, { session: ses, origin });
        return callback(true);
      }
      this.ask(
        wc,
        origin,
        keys,
        privateMode,
        valid,
        `${keys.join(" + ")} access`,
        (allow) => {
          if (
            allow &&
            keys.some((k) =>
              ["microphone", "camera", "display-capture"].includes(k),
            )
          )
            this.capture.set(wc.id, { session: ses, origin });
          callback(allow);
        },
      );
    });
    ses.setDisplayMediaRequestHandler(
      async (request, callback) => {
        const wc = request.frame ? webContents.fromFrame(request.frame) : null;
        const origin = permissionOrigin(request.securityOrigin);
        const valid = wc && request.frame ? this.context(wc, request.frame.url, request.frame === wc.mainFrame, request.frame) : undefined;
        let responded = false;
        const respond = (streams: Electron.Streams) => {
          if (responded || request.frame?.isDestroyed()) return;
          responded = true;
          try { callback(valid?.() ? streams : {}); }
          catch { console.warn("Screen sharing request expired."); }
        };
        if (!wc || !origin || !request.userGesture || !valid?.() || wc.session !== ses) return respond({});
        try {
          const sources = await desktopCapturer.getSources({
            types: ["screen", "window"],
            thumbnailSize: { width: 0, height: 0 },
          });
          if (wc.isDestroyed() || !sources.length) {
            respond({});
            return;
          }
          this.ask(
            wc,
            origin,
            ["display-capture"],
            privateMode,
            valid,
            "Select a screen or window to share. System audio depends on the platform.",
            (allow, source) => {
              const video = sources.find((s) => s.id === source);
              if (allow && video) this.capture.set(wc.id, { session: ses, origin });
              respond(allow && video ? { video } : {});
            },
            sources.map((s) => ({ id: s.id, name: s.name })),
          );
        } catch {
          respond({});
        }
      },
      { useSystemPicker: true },
    );
    ses.setDevicePermissionHandler(() => false);
  }
  private ask(
    wc: Electron.WebContents,
    origin: string,
    keys: string[],
    privateMode: boolean,
    valid: () => boolean,
    details: string,
    decide: Pending["decide"],
    sources?: PermissionPrompt["sources"],
  ): void {
    if (
      [...this.pending.values()].some((p) => p.wc.id === wc.id) ||
      this.pending.size >= 20 || !valid()
    ) {
      decide(false);
      return;
    }
    const id = randomUUID();
    const prompt: PermissionPrompt = {
      id,
      origin,
      permission: keys.join(", "),
      details,
      canRemember: !privateMode && !sources,
      sources,
    };
    const timer = setTimeout(() => this.finish(id, false), 45000);
    timer.unref();
    this.pending.set(id, {
      wc,
      origin,
      keys,
      prompt,
      privateMode,
      valid,
      decide,
      timer,
    });
    this.prompt(wc, prompt);
  }
  reply(wcIds: number[], payload: ActionPayloads["permission:reply"]): void {
    const p = this.pending.get(payload.id);
    if (!p || !wcIds.includes(p.wc.id))
      throw new Error("Permission request has expired.");
    if (!p.valid()) {
      this.finish(payload.id, false);
      return;
    }
    if (
      p.prompt.sources &&
      !p.prompt.sources.some((s) => s.id === payload.sourceId) &&
      payload.allow
    )
      throw new Error("Choose a screen or window.");
    if (!p.prompt.sources) {
      for (const key of p.keys) {
        const decisions = this.temporary.get(p.wc.session);
        if (decisions) {
          decisions.set(this.key(p.origin, key), payload.allow);
          while (decisions.size > 2000) decisions.delete(decisions.keys().next().value!);
        }
        if (payload.remember && !p.privateMode) {
          this.store.permissions = this.store.permissions.filter(
            (r) => r.origin !== p.origin || r.permission !== key,
          );
          this.store.permissions.push({
            origin: p.origin,
            permission: key,
            decision: payload.allow ? "allow" : "block",
          });
          this.store.permissions = this.store.permissions.slice(-2000);
          this.store.changed("permissions");
        }
      }
    }
    this.finish(payload.id, payload.allow, payload.sourceId);
  }
  private finish(id: string, allow: boolean, source?: string): void {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    this.prompt(p.wc, undefined);
    try { p.decide(allow && p.valid(), source); }
    catch { console.warn("Permission request expired."); }
  }
  cancelFor(wcId: number): void {
    this.capture.delete(wcId);
    for (const [id, p] of this.pending)
      if (p.wc.id === wcId) this.finish(id, false);
  }
  reset(ses: Electron.Session, origin?: string): void {
    const decisions = this.temporary.get(ses);
    if (origin) for (const key of decisions?.keys() || []) {
      if (JSON.parse(key)[0] === origin) decisions?.delete(key);
    } else this.temporary.set(ses, new Map());
    for (const [id, pending] of this.pending)
      if (pending.wc.session === ses && (!origin || pending.origin === origin)) this.finish(id, false);
    for (const [id, capture] of this.capture)
      if (capture.session === ses && (!origin || capture.origin === origin)) {
        this.capture.delete(id);
        const wc = webContents.fromId(id);
        if (wc && !wc.isDestroyed()) wc.reload();
      }
  }
  forgetPrivate(session?: Electron.Session): void {
    for (const [id, p] of this.pending)
      if (p.privateMode && (!session || p.wc.session === session))
        this.finish(id, false);
    if (session) this.temporary.delete(session);
  }
}
