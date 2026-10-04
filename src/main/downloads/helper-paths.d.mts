export interface VideoToolOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  resourcesPath?: string;
  progress?: (message: string) => void;
}
export function videoHelperPaths(options?: VideoToolOptions): {
  directory: string;
  python: string;
  helper: string;
  legacyHelper: string;
  portable?: string;
  bundled?: string;
};
export function videoToolCandidates(name: string, options?: VideoToolOptions): string[];
export function resolveVideoTool(name: string, options?: VideoToolOptions): string | undefined;
export function videoToolArguments(options?: VideoToolOptions): string[];
export function videoHelperStatus(version: string, options?: VideoToolOptions): Promise<string>;
export function installVideoHelper(options?: VideoToolOptions): Promise<string>;
