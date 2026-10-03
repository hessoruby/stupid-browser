import { app } from "electron";
import { spawn } from "node:child_process";
import { ProfileRegistry } from "./registry";
import type { PixelWindow } from "../windows/browser-window";
export class ProfileController {
  readonly pendingURLs: string[] = [];
  private loggedOut = false;
  constructor(
    readonly registry: ProfileRegistry,
    readonly currentId: string,
    private root: string,
  ) {}
  state() {
    return {
      currentId: this.currentId,
      currentName:
        this.registry.list().find((profile) => profile.id === this.currentId)
          ?.username || "Default",
      available: this.registry.list(),
    };
  }
  refresh(): void {
    this.registry.refresh();
  }
  logout(): void {
    this.loggedOut = true;
    this.registry.logout(this.currentId);
  }
  async create(
    owner: PixelWindow,
    username: string,
    password: string,
  ): Promise<void> {
    this.checkOwner(owner);
    const profile = await this.registry.create(username, password);
    this.checkOwner(owner);
    this.launch(owner, profile.id);
  }
  async open(owner: PixelWindow, id: string, password: string): Promise<void> {
    this.checkOwner(owner);
    await this.registry.authenticate(id, password);
    this.checkOwner(owner);
    this.launch(owner, id);
  }
  private checkOwner(owner: PixelWindow): void {
    if (this.loggedOut || owner.disposing || owner.window.isDestroyed())
      throw new Error("The profile window is closed or logged out.");
  }
  private launch(owner: PixelWindow, id: string): void {
    if (id === this.currentId) {
      this.registry.remember(id);
      owner.active?.navigate(this.pendingURLs.shift() || "pixel://newtab");
      this.pendingURLs.splice(0).forEach((url) => owner.newTab(url, true));
      owner.notify("This profile is already open in this window.");
      return;
    }
    const token = this.registry.ticket(id);
    const child = spawn(
      process.execPath,
      [
        ...(app.isPackaged ? [] : [this.root]),
        `--sb-profile=${id}`,
        `--sb-ticket=${token}`,
        ...this.pendingURLs.splice(0),
      ],
      {
        detached: true,
        stdio: "ignore",
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: undefined,
          PIXEL_USER_DATA: this.registry.root,
        },
      },
    );
    child.once("error", (error) =>
      owner.notify("Profile could not open: " + error.message),
    );
    child.unref();
    owner.notify("Opening profile in a separate window…");
  }
}
