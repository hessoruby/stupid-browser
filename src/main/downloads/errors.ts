export function videoError(error: unknown): string {
  const value = error as {
    stderr?: string;
    message?: string;
    code?: string;
    killed?: boolean;
  };
  const detail = (value.stderr || value.message || String(error))
    .slice(-1600)
    .replace(/https?:\/\/\S+/g, "[site URL]");
  let advice = "";
  if (value.code === "ENOENT")
    advice =
      "Video helper is missing. Click UPDATE HELPER; install Python, Node.js and FFmpeg if needed.";
  else if (
    /ffmpeg.*(?:not found|not installed|not available)|ffprobe.*not found/i.test(
      detail,
    )
  )
    advice = "FFmpeg is missing. On Arch Linux run: sudo pacman -S ffmpeg.";
  else if (
    /HTTP Error 403|HTTP Error 401|sign.in|login|private video|cookies/i.test(
      detail,
    )
  )
    advice =
      "The site denied access or requires login. Browser login is not shared with the helper. Updating the helper may help with site changes.";
  else if (/Unsupported URL/i.test(detail))
    advice =
      "This page is not supported by the video helper. Try a direct video file or another supported video page.";
  else if (
    value.killed ||
    /timed? out|ETIMEDOUT|ENOTFOUND|network|connection refused/i.test(detail)
  )
    advice =
      "The video request timed out or the network failed. Check your connection and scan again.";
  else if (/DRM|protected media/i.test(detail))
    advice = "This media is protected. The downloader cannot decrypt it.";
  return advice ? advice + "\n" + detail : detail;
}
