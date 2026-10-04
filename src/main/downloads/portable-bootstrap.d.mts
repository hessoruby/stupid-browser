export function approvedVideoToolURL(value: string | URL): URL;
export function downloadPinnedVideoTool(asset: { url: string; size: number; sha256: string }, destination: string, signal?: AbortSignal): Promise<void>;
export function extractVideoToolZip(archive: string, destination: string, selected: Record<string, string>, signal?: AbortSignal): Promise<void>;
export function installPortableVideoTools(directory: string, progress?: (message: string) => void): Promise<string>;
export function activatePortableVideoTools(directory: string, staging: string): Promise<void>;
export function withPortableVideoToolLock<T>(directory: string, action: () => Promise<T>): Promise<T>;
export const ffmpegVideoToolAsset: Readonly<{ name: string; url: string; size: number; sha256: string }>;
export const ffmpegVideoToolMembers: Readonly<Record<string, string>>;
