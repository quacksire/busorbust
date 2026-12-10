import { DEFAULT_AGENCY } from "./constants.ts";
import {
	getCancelTotal,
	getPlayer,
	getRiderStoryQuotePermission,
	listRiderStories,
	saveLinkedTokens,
	updateRiderStoryStatus,
	type RiderStoryStatus,
} from "./db.ts";
import { finalizeDay } from "./finalize.ts";
import { rebuildCanceledTrips, scanCanceledTrips } from "./gtfs.ts";
import { SLASH_COMMANDS } from "./discord/commands.ts";
import {
	registerCommands,
	registerRoleConnectionMetadata,
} from "./discord/api.ts";
import { handleInteraction } from "./discord/interactions.ts";
import {
	exchangeCode,
	fetchOAuthUserId,
	linkedRoleAuthorizeUrl,
	syncLinkedRoleMetadata,
} from "./discord/linked-roles.ts";
import { verifyDiscordRequest } from "./discord/verify.ts";
import {
	beginWebAuth,
	completeWebAuth,
	configuredWebBaseUrl,
	handleWebAuthLogout,
	handleWebAuthMe,
	handleGuestLogin,
	hasWebAuthState,
	webAuthOptions,
} from "./discord/web-auth.ts";
import { countCanceledTrips } from "./kv-cancels.ts";
import {
	handlePublicDay,
	handlePublicDays,
	handlePublicGuess,
	handlePublicLive,
	handlePublicLeaderboard,
	handlePublicStory,
	publicOptions,
} from "./public-api.ts";
import {
	activeServiceDate,
	countIsVisible,
	gamePhase,
	pacificServiceDate,
} from "./time.ts";

function json(data: unknown, status = 200): Response {
	return Response.json(data, { status });
}

function text(body: string, status = 200): Response {
	return new Response(body, {
		status,
		headers: { "Content-Type": "text/plain; charset=utf-8" },
	});
}

function agencyOf(url: URL): string {
	return url.searchParams.get("agency") ?? DEFAULT_AGENCY;
}

export async function handleHttp(
	request: Request,
	env: Env,
): Promise<Response> {
	const url = new URL(request.url);
	const path = url.pathname.replace(/\/+$/, "") || "/";

	if (request.method === "OPTIONS" && path.startsWith("/api/")) {
		if (
			path.startsWith("/api/auth/") ||
			path === "/api/guess" ||
			path === "/api/stories"
		) {
			return webAuthOptions(request, env);
		}
		return publicOptions();
	}

	if (request.method === "GET" && path === "/api/auth/start") {
		return beginWebAuth(request, env);
	}

	if (request.method === "GET" && path === "/api/auth/me") {
		return handleWebAuthMe(request, env);
	}

	if (request.method === "POST" && path === "/api/auth/guest") {
		return handleGuestLogin(request, env);
	}

	if (request.method === "POST" && path === "/api/auth/logout") {
		return handleWebAuthLogout(request, env);
	}

	if (request.method === "GET" && path === "/api/live") {
		return handlePublicLive(url, env);
	}

	if (request.method === "GET" && path === "/api/leaderboard") {
		return handlePublicLeaderboard(env);
	}

	if (request.method === "POST" && path === "/api/guess") {
		return handlePublicGuess(request, env);
	}

	if (request.method === "POST" && path === "/api/stories") {
		return handlePublicStory(request, env);
	}

	if (request.method === "GET" && path === "/api/days") {
		return handlePublicDays(url, env);
	}

	if (request.method === "GET" && path === "/api/day") {
		return handlePublicDay(url, env);
	}

	if (request.method === "POST" && path === "/interactions") {
		const { valid, body } = await verifyDiscordRequest(
			request,
			env.DISCORD_PUBLIC_KEY,
		);
		if (!valid) return new Response("invalid request signature", { status: 401 });
		return handleInteraction(env, JSON.parse(body));
	}

	if (request.method === "GET" && path === "/get_current_count") {
		const agency = agencyOf(url);
		const serviceDate = activeServiceDate();
		const phase = gamePhase();
		const count = await countCanceledTrips(
			env.CANCELED_TRIPS,
			agency,
			serviceDate,
		);
		return json({
			agency,
			service_date: serviceDate,
			phase,
			cancel_count: countIsVisible(phase) ? count : null,
			cancel_count_internal: count,
			finalized: false,
		});
	}

	if (request.method === "GET" && path === "/get_total") {
		const agency = agencyOf(url);
		const serviceDate =
			url.searchParams.get("service_date") ?? pacificServiceDate();
		const total = await getCancelTotal(env.HISTORY, serviceDate, agency);
		return json({
			agency,
			service_date: serviceDate,
			cancel_count: total,
			finalized: total !== null,
		});
	}

	if (request.method === "GET" && path === "/get_player") {
		const userId = url.searchParams.get("user_id");
		if (!userId) return json({ error: "user_id required" }, 400);
		const player = await getPlayer(env.HISTORY, userId);
		if (!player) return json({ error: "not found" }, 404);
		return json(player);
	}

	if (request.method === "GET" && path === "/linked-roles") {
		const redirectUri = `${url.origin}/oauth/callback`;
		const authorize = linkedRoleAuthorizeUrl(env, redirectUri);
		return new Response(
			`<!doctype html><meta charset=utf-8><title>Bus or Bust</title>
			<body style="font-family:system-ui;padding:2rem">
			<h1>Bus or Bust</h1>
			<p><a href="${authorize}">Link Discord</a></p>`,
			{ headers: { "Content-Type": "text/html; charset=utf-8" } },
		);
	}

	if (request.method === "GET" && path === "/oauth/callback") {
		if (hasWebAuthState(url)) {
			return completeWebAuth(request, env, url);
		}
		const code = url.searchParams.get("code");
		if (!code) return text("missing code", 400);
		const redirectUri = `${url.origin}/oauth/callback`;
		const token = await exchangeCode(env, code, redirectUri);
		if (!token) return text("oauth failed", 400);
		const userId = await fetchOAuthUserId(token.access_token);
		if (!userId) return text("could not resolve user", 400);
		await saveLinkedTokens(
			env.HISTORY,
			userId,
			token.access_token,
			token.refresh_token ?? null,
			Math.floor(Date.now() / 1000) + token.expires_in,
		);
		await syncLinkedRoleMetadata(env, userId);
		return new Response(null, {
			status: 302,
			headers: {
				Location: `${configuredWebBaseUrl(env)}/linked`,
				"Cache-Control": "no-store",
			},
		});
	}

	if (request.method === "POST" && path === "/admin/register-commands") {
		if (!authorizeAdmin(request, env)) return text("unauthorized", 401);
		const res = await registerCommands(
			env.DISCORD_APPLICATION_ID,
			env.DISCORD_BOT_TOKEN,
			[...SLASH_COMMANDS],
		);
		const body = await res.text();
		return new Response(body, {
			status: res.status,
			headers: { "Content-Type": "application/json" },
		});
	}

	if (request.method === "POST" && path === "/admin/register-linked-role-metadata") {
		if (!authorizeAdmin(request, env)) return text("unauthorized", 401);
		const res = await registerRoleConnectionMetadata(
			env.DISCORD_APPLICATION_ID,
			env.DISCORD_BOT_TOKEN,
		);
		const body = await res.text();
		return new Response(body, {
			status: res.status,
			headers: { "Content-Type": "application/json" },
		});
	}

	if (request.method === "GET" && path === "/admin/stories") {
		if (!authorizeAdmin(request, env)) return text("unauthorized", 401);
		const status = url.searchParams.get("status") ?? "new";
		const allowedStatuses = new Set(["new", "reviewed", "approved", "archived", "all"]);
		if (!allowedStatuses.has(status)) {
			return json({ error: "status must be new, reviewed, approved, archived, or all" }, 400);
		}
		const limit = Number(url.searchParams.get("limit") ?? 100);
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
			return json({ error: "limit must be between 1 and 200" }, 400);
		}
		return json({
			stories: await listRiderStories(env.HISTORY, status as RiderStoryStatus | "all", limit),
		});
	}

	if (request.method === "POST" && path === "/admin/stories/status") {
		if (!authorizeAdmin(request, env)) return text("unauthorized", 401);
		let body: { id?: unknown; status?: unknown };
		try {
			body = await request.json();
		} catch {
			return json({ error: "Invalid JSON." }, 400);
		}
		const id = body.id;
		const status = body.status;
		if (!Number.isSafeInteger(id) || typeof id !== "number" || id < 1) {
			return json({ error: "id must be a positive integer" }, 400);
		}
		if (!isRiderStoryStatus(status)) {
			return json({ error: "status must be new, reviewed, approved, or archived" }, 400);
		}
		if (status === "approved") {
			const canQuote = await getRiderStoryQuotePermission(env.HISTORY, id);
			if (canQuote === null) return json({ error: "Story not found." }, 404);
			if (!canQuote) {
				return json({ error: "This story has not opted in to anonymous quotes." }, 409);
			}
		}
		const updated = await updateRiderStoryStatus(env.HISTORY, id, status);
		return updated ? json({ ok: true }) : json({ error: "Story not found." }, 404);
	}

	if (request.method === "POST" && path === "/admin/scan") {
		if (!authorizeAdmin(request, env)) return text("unauthorized", 401);
		const agency = agencyOf(url);
		const scanned = await scanCanceledTrips(env, agency);
		return json({
			agency,
			service_date: scanned.serviceDate,
			scanned_canceled: scanned.found,
			kv_count: scanned.total,
			delta: scanned.delta,
		});
	}

	if (request.method === "POST" && path === "/admin/rebuild") {
		if (!authorizeAdmin(request, env)) return text("unauthorized", 401);
		const agency = agencyOf(url);
		const rebuilt = await rebuildCanceledTrips(env, agency);
		return json({
			agency,
			service_date: rebuilt.serviceDate,
			cleared_keys: rebuilt.cleared,
			scanned_canceled: rebuilt.found,
			kv_count: rebuilt.total,
		});
	}

	if (request.method === "POST" && path === "/admin/finalize") {
		if (!authorizeAdmin(request, env)) return text("unauthorized", 401);
		const agency = agencyOf(url);
		const force = url.searchParams.get("force") === "1";
		const resultsOnly = url.searchParams.get("results_only") === "1";
		const serviceDate = url.searchParams.get("service_date") ?? undefined;
		const countRaw = url.searchParams.get("count");
		const cancelCount =
			countRaw !== null && countRaw !== ""
				? Number(countRaw)
				: undefined;
		if (
			cancelCount !== undefined &&
			(!Number.isInteger(cancelCount) || cancelCount < 0)
		) {
			return json({ error: "count must be a non-negative integer" }, 400);
		}
		const result = await finalizeDay(env, agency, {
			force,
			resultsOnly,
			serviceDate,
			cancelCount,
		});
		return json(result);
	}

	if (request.method === "GET" && path === "/health") {
		return json({ ok: true, service: "busorbust" });
	}

	if (path === "/" || path === "") {
		return text("busorbust");
	}

	return text("not found", 404);
}

function authorizeAdmin(request: Request, env: Env): boolean {
	const header = request.headers.get("Authorization") ?? "";
	const expected = `Bearer ${env.ADMIN_TOKEN}`;
	return header === expected;
}

function isRiderStoryStatus(value: unknown): value is RiderStoryStatus {
	return value === "new" || value === "reviewed" || value === "approved" || value === "archived";
}
