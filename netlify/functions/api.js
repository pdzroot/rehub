// Netlify entry (see netlify.toml).
const serverless = require("serverless-http");
process.env.DOWNLOAD_REDIRECT = "1";
exports.handler = serverless(require("../../src/app"));
