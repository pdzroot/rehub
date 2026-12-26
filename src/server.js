// The full app: web server plus the Telegram bot, for hosts that keep a process running.
const app = require("./app");
const { startBot, getBotStatus } = require("./bot");

app.locals.botStatus = getBotStatus;

// Exit at once on redeploy, so the old bot stops polling before the new one starts.
process.on("SIGTERM", () => process.exit(0));

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  console.log(`Video Source Hub running on port ${port} (storage: github-file)`);
  startBot(app.locals.sources);
});
