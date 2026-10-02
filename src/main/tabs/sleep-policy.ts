export interface SleepConditions {
  active: boolean;
  pinned: boolean;
  neverSleep: boolean;
  loading: boolean;
  playing: boolean;
  downloading: boolean;
  uploading: boolean;
  permission: boolean;
  sharing: boolean;
  devtools: boolean;
  fullscreen: boolean;
  recording: boolean;
  interaction: boolean;
}
export function sleepBlocker(
  state: SleepConditions,
  automatic: boolean,
): string | undefined {
  if (state.active) return "Active tabs stay awake.";
  if (automatic && (state.pinned || state.neverSleep))
    return "This tab is excluded from automatic sleep.";
  for (const key of [
    "loading",
    "playing",
    "downloading",
    "uploading",
    "permission",
    "sharing",
    "devtools",
    "fullscreen",
    "recording",
    "interaction",
  ] as const)
    if (state[key]) return `This tab stays awake while ${key} is active.`;
  return undefined;
}
export function sleepDelay(
  enabled: boolean,
  minutes: number,
): number | undefined {
  return enabled && [15, 30, 60].includes(minutes)
    ? minutes * 60000
    : undefined;
}
