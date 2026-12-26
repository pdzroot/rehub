// Cloudflare Workers entry (see wrangler.toml).
import { httpServerHandler } from "cloudflare:node";
import sourcesTxt from "../data/sources.txt";
import app from "../src/app.js";

globalThis.DATA_FILES = { "sources.txt": sourcesTxt, "sources.json": "{}" };
process.env.DOWNLOAD_REDIRECT = "1";

app.listen(3000);
export default httpServerHandler({ port: 3000 });
