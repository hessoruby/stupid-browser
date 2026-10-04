export function videoError(error: unknown, platform: NodeJS.Platform = process.platform): string {
  const value = error as {
    stderr?: string;
    message?: string;
    code?: string;
    killed?: boolean;
    path?: string;
  };
  const detail = (value.stderr || value.message || String(error))
    .slice(-1600)
    .replace(/https?:\/\/\S+/g, "[site URL]");
  let advice = "";
  if (value.code === "ENOENT" && /python|(?:^|[\\/])py(?:\.exe)?$/i.test(value.path || value.message || ""))
    advice = "Python 3.10 or newer is missing. Install it from python.org/downloads/ and restart the browser before clicking UPDATE HELPER.";
  else if (value.code === "ENOENT" && /ffmpeg|ffprobe/i.test(value.path || value.message || ""))
    advice = "FFmpeg with FFprobe is missing. Install it from ffmpeg.org/download.html or your package manager, then restart the browser.";
  else if (value.code === "ENOENT")
    advice =
      platform === "win32"
        ? "Video helper is missing. Click UPDATE HELPER to download verified portable yt-dlp, Node.js and FFmpeg tools. An internet connection is required."
        : "Video helper is missing. Click UPDATE HELPER to install yt-dlp; this needs Python 3.10 or newer. YouTube extraction also needs Node.js 22 or newer, and merging needs FFmpeg with FFprobe.";
  else if (
    /ffmpeg.*(?:not found|not installed|not available)|ffprobe.*not found/i.test(
      detail,
    )
  )
    advice = platform === "win32"
      ? "FFmpeg with FFprobe is missing. Click UPDATE HELPER to install portable video tools, or install FFmpeg from ffmpeg.org/download.html and restart the browser."
      : "FFmpeg with FFprobe is missing. Install it from ffmpeg.org/download.html or your package manager, then restart the browser.";
  else if (/no (?:supported )?JavaScript runtime|JavaScript runtime.*(?:not found|unavailable)|node.*(?:not found|unsupported|too old)/i.test(detail))
    advice = platform === "win32"
      ? "YouTube extraction needs Node.js 22 or newer. Click UPDATE HELPER to install the portable runtime, or install it from nodejs.org and restart the browser."
      : "YouTube extraction needs Node.js 22 or newer. Install it from nodejs.org and restart the browser; the browser's bundled runtime is separate from this helper.";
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
