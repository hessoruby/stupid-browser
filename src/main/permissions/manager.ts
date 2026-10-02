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
  decide: (allow: boolean, source?: string) => void;
  timer: NodeJS.Timeout;
}
export class PermissionManager {
  private capture = new Set<number>();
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
  ) {}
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
        const origin = permissionOrigin(requestingOrigin);
        const keys = permissionKeys(permission, details);
        const allowed =
          !!origin &&
          keys.length > 0 &&
          keys.every(
            (key) => this.decision(ses, origin, key, privateMode) === true,
          ) &&
          (!wc || !wc.isDestroyed());
        if (
          allowed &&
          wc &&
          keys.some((key) =>
            ["microphone", "camera", "display-capture"].includes(key),
          )
        )
          this.capture.add(wc.id);
        return allowed;
      },
    );
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const origin = permissionOrigin(
        "requestingUrl" in details ? details.requestingUrl : wc.getURL(),
      );
      const keys = permissionKeys(permission, {
        mediaTypes: "mediaTypes" in details ? details.mediaTypes : undefined,
      });
      if (!origin || !keys.length || wc.isDestroyed()) return callback(false);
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
          this.capture.add(wc.id);
        return callback(true);
      }
      this.ask(
        wc,
        origin,
        keys,
        privateMode,
        `${keys.join(" + ")} access`,
        (allow) => {
          if (
            allow &&
            keys.some((k) =>
              ["microphone", "camera", "display-capture"].includes(k),
            )
          )
            this.capture.add(wc.id);
          callback(allow);
        },
      );
    });
    ses.setDisplayMediaRequestHandler(
      async (request, callback) => {
        const wc = request.frame ? webContents.fromFrame(request.frame) : null;
        const origin = permissionOrigin(request.securityOrigin);
        if (!wc || !origin || !request.userGesture) {
          callback({});
          return;
        }
        try {
          const sources = await desktopCapturer.getSources({
            types: ["screen", "window"],
            thumbnailSize: { width: 0, height: 0 },
          });
          if (wc.isDestroyed() || !sources.length) {
            callback({});
            return;
          }
          this.ask(
            wc,
            origin,
            ["display-capture"],
            privateMode,
            "Select a screen or window to share. System audio depends on the platform.",
            (allow, source) => {
              const video = sources.find((s) => s.id === source);
              if (allow && video) this.capture.add(wc.id);
              callback(allow && video ? { video } : {});
            },
            sources.map((s) => ({ id: s.id, name: s.name })),
          );
        } catch {
          callback({});
        }
      },
      { useSystemPicker: true },
    );
  }
  private ask(
    wc: Electron.WebContents,
    origin: string,
    keys: string[],
    privateMode: boolean,
    details: string,
    decide: Pending["decide"],
    sources?: PermissionPrompt["sources"],
  ): void {
    if (
      [...this.pending.values()].some((p) => p.wc.id === wc.id) ||
      this.pending.size > 20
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
      decide,
      timer,
    });
    this.prompt(wc, prompt);
  }
  reply(wcIds: number[], payload: ActionPayloads["permission:reply"]): void {
    const p = this.pending.get(payload.id);
    if (!p || !wcIds.includes(p.wc.id))
      throw new Error("Permission request has expired.");
    if (p.wc.isDestroyed() || permissionOrigin(p.wc.getURL()) !== p.origin) {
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
        this.temporary
          .get(p.wc.session)
          ?.set(this.key(p.origin, key), payload.allow);
        if (payload.remember && !p.privateMode) {
          this.store.permissions = this.store.permissions.filter(
            (r) => r.origin !== p.origin || r.permission !== key,
          );
          this.store.permissions.push({
            origin: p.origin,
            permission: key,
            decision: payload.allow ? "allow" : "block",
          });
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
    p.decide(allow, source);
  }
  cancelFor(wcId: number): void {
    this.capture.delete(wcId);
    for (const [id, p] of this.pending)
      if (p.wc.id === wcId) this.finish(id, false);
  }
  reset(ses: Electron.Session): void {
    this.temporary.set(ses, new Map());
  }
  forgetPrivate(session?: Electron.Session): void {
    for (const [id, p] of this.pending)
      if (p.privateMode && (!session || p.wc.session === session))
        this.finish(id, false);
  }
}
