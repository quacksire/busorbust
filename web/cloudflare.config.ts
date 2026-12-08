import { defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "busorbust-web",
		compatibilityDate: "2026-11-22",
		workersDev: true,
		assets: {
			basePath: "/busorbust",
		},
		triggers: [
			triggers.fetch({
				pattern: "transitrid.ing/busorbust*",
				zone: "transitrid.ing",
			}),
		],
	},
});
