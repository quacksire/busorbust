import { agencyLabel, DEFAULT_AGENCY } from "./constants.ts";
import {
	getCancelTotal,
	getEarliestServiceDate,
	getPlayerDisplayNames,
	listGuesses,
	listRecentCancelTotals,
	listGlobalLeaderboard,
	insertGuess,
	insertRiderStory,
	upsertPlayerDisplayName,
} from "./db.ts";
import { fetchDiscordDisplayName } from "./discord/api.ts";
import { currentWebUser, webAuthJson } from "./discord/web-auth.ts";
import { pickWinners, buildLeaderboard } from "./finalize.ts";
import { countCanceledTrips } from "./kv-cancels.ts";
import {
	activeServiceDate,
	betCloseUnix,
	countIsVisible,
	countStopsUnix,
	formatServiceDate,
	gamePhase,
	nextServiceDate,
	resultsUnix,
} from "./time.ts";

/** Fallback if D1 has no history yet. */
const GAME_START_FALLBACK = "20261119";

function json(data: unknown, status = 200): Response {
	return Response.json(data, {
		status,
		headers: {
			"Access-Control-Allow-Origin": "*",
			"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
			"Access-Control-Allow-Headers": "Content-Type",
			"Cache-Control": "public, max-age=15",
		},
	});
}

/** Accept one authenticated web guess per user and service day. */
export async function handlePublicGuess(request: Request, env: Env): Promise<Response> {
	const user = await currentWebUser(request, env);
	if (!user) return webAuthJson(request, env, { error: "Choose a username or continue with Discord to submit a guess." }, 401);
	const phase = gamePhase();
	if (phase !== "betting") return webAuthJson(request, env, { error: "Bets are closed for this round." }, 409);
	let body: { guess?: unknown };
	try { body = await request.json(); } catch { return webAuthJson(request, env, { error: "Invalid JSON." }, 400); }
	const guess = body.guess;
	if (typeof guess !== "number" || !Number.isSafeInteger(guess) || guess < 0 || guess > 100000) return webAuthJson(request, env, { error: "Enter a whole number from 0 to 100,000." }, 400);
	const userId = user.id;
	const serviceDate = activeServiceDate();
	const inserted = await insertGuess(env.HISTORY, { serviceDate, agency: DEFAULT_AGENCY, userId, guess });
	if (!inserted) return webAuthJson(request, env, { error: "You already submitted a guess for this round." }, 409);
	if (user.provider === "discord") {
		await upsertPlayerDisplayName(env.HISTORY, userId, user.global_name || user.username);
	}
	return webAuthJson(request, env, { ok: true, guess });
}

const STORY_IMPACTS = new Set([
	"missed-connection",
	"work-or-school",
	"appointment",
	"long-wait",
	"other",
]);

function validCalendarDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const date = new Date(`${value}T00:00:00.000Z`);
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function verifyStoryTurnstile(
	token: string,
	env: Env,
): Promise<"valid" | "invalid" | "unavailable"> {
	if (!env.TURNSTILE_SECRET) return "unavailable";
	try {
		const expectedHostname = new URL(env.WEB_ORIGIN || "https://transitrid.ing").hostname;
		const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token }),
			signal: AbortSignal.timeout(5_000),
		});
		if (!response.ok) return "unavailable";
		const result = await response.json() as {
			success?: boolean;
			hostname?: string;
			action?: string;
		};
		return result.success === true && result.hostname === expectedHostname && result.action === "rider_story"
			? "valid"
			: "invalid";
	} catch {
		return "unavailable";
	}
}

/** Accept a private rider story for organizer review. */
export async function handlePublicStory(
	request: Request,
	env: Env,
): Promise<Response> {
	let body: {
		story?: unknown;
		impact?: unknown;
		route?: unknown;
		happened_on?: unknown;
		permission_to_quote?: unknown;
		website?: unknown;
		turnstile_token?: unknown;
	};
	try {
		body = await request.json();
	} catch {
		return webAuthJson(request, env, { error: "Send the form as JSON." }, 400);
	}

	// Quietly accept but discard common bot form fills.
	if (typeof body.website === "string" && body.website.trim()) {
		return webAuthJson(request, env, { ok: true }, 202);
	}

	const story = typeof body.story === "string" ? body.story.trim() : "";
	const impact = typeof body.impact === "string" ? body.impact : "";
	const route = typeof body.route === "string" ? body.route.trim() : "";
	const happenedOn = typeof body.happened_on === "string" ? body.happened_on : "";
	if (story.length < 20 || story.length > 2000) {
		return webAuthJson(
			request,
			env,
			{ error: "Tell us what happened in 20 to 2,000 characters." },
			400,
		);
	}
	if (!STORY_IMPACTS.has(impact)) {
		return webAuthJson(request, env, { error: "Choose what the cancellation affected." }, 400);
	}
	if (route.length > 40) {
		return webAuthJson(request, env, { error: "Route must be 40 characters or fewer." }, 400);
	}
	if (happenedOn && !validCalendarDate(happenedOn)) {
		return webAuthJson(request, env, { error: "Enter a valid date." }, 400);
	}
	const turnstileToken = typeof body.turnstile_token === "string"
		? body.turnstile_token.trim()
		: "";
	if (!turnstileToken || turnstileToken.length > 2048) {
		return webAuthJson(request, env, { error: "Please retry the security check and submit again." }, 400);
	}
	const turnstile = await verifyStoryTurnstile(turnstileToken, env);
	if (turnstile === "unavailable") {
		return webAuthJson(request, env, { error: "Story submissions are temporarily unavailable. Please try again shortly." }, 503);
	}
	if (turnstile !== "valid") {
		return webAuthJson(request, env, { error: "The security check could not verify this submission. Please try again." }, 403);
	}

	await insertRiderStory(env.HISTORY, {
		story,
		impact,
		route: route || null,
		happenedOn: happenedOn || null,
		permissionToQuote: body.permission_to_quote === true,
	});
	return webAuthJson(request, env, { ok: true }, 201);
}

export async function handlePublicLeaderboard(env: Env): Promise<Response> {
	const leaderboard = await listGlobalLeaderboard(env.HISTORY);
	return json({
		leaderboard: leaderboard.map((row) => ({
			discord_user_id: row.discord_user_id,
			display_name: row.display_name,
			xp: row.xp,
		})),
	});
}

export function publicOptions(): Response {
	return new Response(null, {
		status: 204,
		headers: {
			"Access-Control-Allow-Origin": "*",
			"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
			"Access-Control-Allow-Headers": "Content-Type",
			"Access-Control-Max-Age": "86400",
		},
	});
}

function agencyOf(url: URL): string {
	return url.searchParams.get("agency") ?? DEFAULT_AGENCY;
}

/** Live board payload for the Astro site. */
export async function handlePublicLive(
	url: URL,
	env: Env,
): Promise<Response> {
	const agency = agencyOf(url);
	const serviceDate = activeServiceDate();
	const phase = gamePhase();
	const count = await countCanceledTrips(
		env.CANCELED_TRIPS,
		agency,
		serviceDate,
	);
	const visible = countIsVisible(phase);

	return json({
		agency,
		agency_label: agencyLabel(agency),
		service_date: serviceDate,
		service_date_label: formatServiceDate(serviceDate),
		phase,
		cancel_count: visible ? count : null,
		schedule: {
			bets_close: betCloseUnix(serviceDate),
			count_stops: countStopsUnix(serviceDate),
			results: resultsUnix(serviceDate),
		},
	});
}

/**
 * Day strip: game start → today → future.
 * Ascending left-to-right; client focuses today.
 */
export async function handlePublicDays(
	url: URL,
	env: Env,
): Promise<Response> {
	const agency = agencyOf(url);
	const futureDays = Math.min(
		14,
		Math.max(0, Number(url.searchParams.get("future") ?? 7) || 7),
	);
	const today = activeServiceDate();
	const start =
		(await getEarliestServiceDate(env.HISTORY, agency)) ?? GAME_START_FALLBACK;

	const rows = await listRecentCancelTotals(env.HISTORY, agency, 90);
	const byDate = new Map(rows.map((r) => [r.service_date, r.cancel_count]));

	const end = (() => {
		let d = today;
		for (let i = 0; i < futureDays; i++) d = nextServiceDate(d);
		return d;
	})();

	const days: Array<{
		service_date: string;
		service_date_label: string;
		cancel_count: number | null;
		is_today: boolean;
	}> = [];

	let cursor = start > today ? today : start;
	// guard runaway loops
	for (let i = 0; i < 120; i++) {
		days.push({
			service_date: cursor,
			service_date_label: formatServiceDate(cursor),
			cancel_count: byDate.get(cursor) ?? null,
			is_today: cursor === today,
		});
		if (cursor >= end) break;
		cursor = nextServiceDate(cursor);
	}

	return json({
		agency,
		agency_label: agencyLabel(agency),
		today,
		game_start: start,
		days,
	});
}

/** One day's reveal + leaderboard. */
export async function handlePublicDay(
	url: URL,
	env: Env,
): Promise<Response> {
	const agency = agencyOf(url);
	const serviceDate = url.searchParams.get("service_date");
	if (!serviceDate || !/^\d{8}$/.test(serviceDate)) {
		return json({ error: "service_date=YYYYMMDD required" }, 400);
	}

	const cancelCount = await getCancelTotal(env.HISTORY, serviceDate, agency);
	if (cancelCount === null) {
		return json(
			{
				agency,
				agency_label: agencyLabel(agency),
				service_date: serviceDate,
				service_date_label: formatServiceDate(serviceDate),
				finalized: false,
				cancel_count: null,
				leaderboard: [],
			},
			404,
		);
	}

	const guesses = await listGuesses(env.HISTORY, serviceDate, agency);
	const winners = pickWinners(guesses, cancelCount);
	const names = await resolveDisplayNames(
		env,
		guesses.map((g) => g.discord_user_id),
		guesses,
	);
	const leaderboard = buildLeaderboard(guesses, cancelCount, winners).map(
		(row) => ({
			discord_user_id: row.discord_user_id,
			display_name: names.get(row.discord_user_id) ?? null,
			guess: row.guess,
			delta: row.delta,
			xp_gain: row.xpGain,
			winner: row.winner,
		}),
	);

	return json({
		agency,
		agency_label: agencyLabel(agency),
		service_date: serviceDate,
		service_date_label: formatServiceDate(serviceDate),
		finalized: true,
		cancel_count: cancelCount,
		leaderboard,
	});
}

async function resolveDisplayNames(
	env: Env,
	userIds: string[],
	guesses: Array<{ discord_user_id: string; display_name?: string | null }>,
): Promise<Map<string, string>> {
	const names = new Map<string, string>();
	for (const g of guesses) {
		if (g.display_name) names.set(g.discord_user_id, g.display_name);
	}
	const missing = userIds.filter((id) => !names.has(id));
	if (missing.length === 0) return names;

	const cached = await getPlayerDisplayNames(env.HISTORY, missing);
	for (const [id, name] of cached) names.set(id, name);

	const stillMissing = missing.filter((id) => !names.has(id));
	await Promise.all(
		stillMissing.map(async (id) => {
			const fetched = await fetchDiscordDisplayName(
				env.DISCORD_BOT_TOKEN,
				id,
			);
			if (!fetched) return;
			names.set(id, fetched);
			await upsertPlayerDisplayName(env.HISTORY, id, fetched);
		}),
	);
	return names;
}
