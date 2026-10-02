export function faviconOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}
export function fallbackLetter(title: string, url: string): string {
  const name =
    title.trim() ||
    (() => {
      try {
        return new URL(url).hostname.replace(/^www\./, "");
      } catch {
        return "?";
      }
    })();
  return (
    Array.from(name)
      .find((letter) => /[\p{L}\p{N}]/u.test(letter))
      ?.toLocaleUpperCase() || "?"
  );
}
