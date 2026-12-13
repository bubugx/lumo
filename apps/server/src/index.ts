import { createApp } from "./app.ts";
const app = await createApp({ logger: true });
await app.listen({
  host: process.env.LUMO_SERVER_HOST || "127.0.0.1",
  port: Number(process.env.PORT || 4545),
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    await app.close();
    process.exit(0);
  });
