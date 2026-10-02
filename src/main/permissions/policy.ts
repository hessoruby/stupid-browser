import { isWebURL } from "../../shared/urls";
export function permissionOrigin(value: string): string | null {
  if (!isWebURL(value)) return null;
  try {
    const u = new URL(value);
    return ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? u.origin
      : null;
  } catch {
    return null;
  }
}
const supported = new Set([
  "notifications",
  "geolocation",
  "geolocation-approximate",
  "clipboard-read",
  "clipboard-sanitized-write",
  "fullscreen",
  "midi",
  "midiSysex",
  "display-capture",
  "pointerLock",
  "keyboardLock",
  "speaker-selection",
  "screen-wake-lock",
  "local-network",
  "loopback-network",
  "local-network-access",
  "persistent-storage",
  "storage-access",
  "top-level-storage-access",
  "mediaKeySystem",
]);
export function permissionNameAllowed(value: string): boolean {
  return supported.has(value) || value === "camera" || value === "microphone";
}
export function permissionKeys(
  permission: string,
  details: { mediaTypes?: string[]; mediaType?: string },
): string[] {
  if (permission === "media") {
    const types =
      details.mediaTypes ?? (details.mediaType ? [details.mediaType] : []);
    return [
      ...new Set(
        types.flatMap((t) =>
          t === "audio" ? ["microphone"] : t === "video" ? ["camera"] : [],
        ),
      ),
    ];
  }
  return supported.has(permission) ? [permission] : [];
}
