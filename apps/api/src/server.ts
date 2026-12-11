import path from "node:path";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { openDb } from "./db.js";
import { createProvider } from "./llm/index.js";

const db = openDb(path.join(config.dataDir, "app.db"));
const llm = createProvider();

// Documents left mid-processing by a restart can't resume (the upload bytes
// were only ever in memory), so mark them failed and ask for a re-upload.
db.prepare(
  `UPDATE documents SET status = 'failed', error = 'Processing was interrupted. Please upload the file again.'
   WHERE status = 'processing'`,
).run();

const app = createApp({ db, llm });
app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port} (LLM: ${llm.name})`);
});
