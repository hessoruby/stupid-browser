import { installVideoHelper } from "../src/main/downloads/helper-paths.mjs";

try {
  console.log(await installVideoHelper());
} catch (error) {
  console.error("Video helper setup failed: " + (error?.stderr || error?.message || String(error)));
  process.exitCode = 1;
}
