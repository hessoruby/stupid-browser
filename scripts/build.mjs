import { build } from "esbuild";
import { mkdir, copyFile, rm } from "node:fs/promises";
await rm("dist", { recursive: true, force: true });
await mkdir("dist/renderer", { recursive: true });
await Promise.all([
  build({ entryPoints: ["src/main/blocker/worker.ts"], outfile: "dist/main/filter-worker.js", bundle: true, platform: "node", format: "cjs", target: "node24", minify: true, legalComments: "none" }),
  build({
    entryPoints: ["src/main/main.ts"],
    outfile: "dist/main/main.js",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    external: ["electron"],
    minify: true,
    legalComments: "none",
  }),
  build({
    entryPoints: ["src/preload/preload.ts"],
    outfile: "dist/preload/preload.js",
    minify: true,
    legalComments: "none",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    external: ["electron"],
  }),
  build({ entryPoints: ["src/preload/unlock.ts"], outfile: "dist/preload/unlock.js", bundle: true, platform: "node", format: "cjs", target: "node24", external: ["electron"], minify: true, legalComments: "none" }),
  build({ entryPoints: ["src/renderer/unlock.ts"], outfile: "dist/renderer/unlock.js", bundle: true, platform: "browser", target: "chrome152", minify: true, legalComments: "none" }),
  build({
    entryPoints: ["src/renderer/browser.ts"],
    outfile: "dist/renderer/browser.js",
    bundle: true,
    platform: "browser",
    target: "chrome146",
    minify: true,
    legalComments: "none",
    loader: { ".png": "file" },
    assetNames: "[name]",
  }),
  copyFile("src/renderer/index.html", "dist/renderer/index.html"),
  copyFile("src/renderer/unlock.html", "dist/renderer/unlock.html"),
  copyFile("src/renderer/unlock.css", "dist/renderer/unlock.css"),
]);
