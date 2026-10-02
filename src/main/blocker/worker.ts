import { parentPort, workerData } from "node:worker_threads";
import { compileRules } from "./compiler";
try {
  const compiled = compileRules(workerData.texts, workerData.selection);
  parentPort?.postMessage({ compiled }, [compiled.data.buffer as ArrayBuffer]);
} catch { parentPort?.postMessage({ error: "Filter compilation failed." }); }
