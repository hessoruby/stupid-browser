export function faviconBytesAllowed(bytes: Uint8Array): "png" | "x-icon" | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 24 || bytes.length > 512 * 1024) return;
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452) {
    const width = view.getUint32(16), height = view.getUint32(20);
    if (width > 0 && height > 0 && width <= 2048 && height <= 2048) return "png";
  }
  if (view.getUint32(0, true) === 65536) {
    const count = view.getUint16(4, true);
    if (!count || count > 64 || 6 + count * 16 > bytes.length) return;
    for (let i = 0; i < count; i++) {
      const entry = 6 + i * 16, size = view.getUint32(entry + 8, true), start = view.getUint32(entry + 12, true);
      if (!size || start < 6 + count * 16 || start + size > bytes.length) return;
      if (size >= 24 && view.getUint32(start) === 0x89504e47 && !faviconBytesAllowed(bytes.subarray(start, start + size))) return;
      if (size >= 12 && view.getUint32(start, true) === 40 && (view.getUint32(start + 4, true) > 2048 || view.getUint32(start + 8, true) > 4096)) return;
    }
    return "x-icon";
  }
}

export function cachedFaviconAllowed(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64000) return false;
  if (!value) return true;
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  return !!match && faviconBytesAllowed(Buffer.from(match[1], "base64")) === "png";
}
