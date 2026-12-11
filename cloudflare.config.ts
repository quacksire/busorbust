import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { FINALIZE_CRON, SCAN_CRON } from "./src/constants.ts";

export default defineConfig({
	worker: {
		name: "busorbust",
		compatibilityDate: "2026-09-25",
		workersDev: true,
		entrypoint,
		triggers: [
			triggers.scheduled({ schedule: SCAN_CRON }),
			triggers.scheduled({ schedule: FINALIZE_CRON }),
		],
		env: {
			CANCELED_TRIPS: bindings.kv({ id: "d2f61040ace9462a89c55ced7b32dd9e" }),
			HISTORY: bindings.d1({
				name: "busorbust",
				id: "8f422aa8-5b8c-476c-9c5a-2fc13ee34711",
			}),
			GTFS_API_KEY: bindings.secret(),
			DISCORD_PUBLIC_KEY: bindings.secret(),
			DISCORD_BOT_TOKEN: bindings.secret(),
			DISCORD_APPLICATION_ID: bindings.secret(),
			DISCORD_CLIENT_SECRET: bindings.secret(),
			ADMIN_TOKEN: bindings.secret(),
			TURNSTILE_SECRET: bindings.secret(),
			WEB_ORIGIN: bindings.text("https://transitrid.ing"),
			WEB_BASE_URL: bindings.text("https://transitrid.ing/busorbust"),
		},
	},
});
