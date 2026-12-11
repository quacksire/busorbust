const API =
	import.meta.env.PUBLIC_API_URL?.replace(/\/$/, "") ||
	"https://busorbust.quacksire.workers.dev";
const SESSION_TOKEN_KEY = "bob_web_session";

function sessionHeaders(headers?: HeadersInit): Headers {
	const output = new Headers(headers);
	try {
		const token = localStorage.getItem(SESSION_TOKEN_KEY);
		if (token) output.set("Authorization", `Bearer ${token}`);
	} catch {
		// The HttpOnly cookie remains available where browser storage is disabled.
	}
	return output;
}

function storeSessionToken(token: unknown): void {
	if (typeof token !== "string" || !token) return;
	try {
		localStorage.setItem(SESSION_TOKEN_KEY, token);
	} catch {
		// The login response also sets an HttpOnly session cookie as a fallback.
	}
}

export type LivePayload = {
	agency: string;
	agency_label: string;
	service_date: string;
	service_date_label: string;
	phase: "preopen" | "betting" | "watching" | "hidden";
	cancel_count: number | null;
	schedule: {
		bets_close: number;
		count_stops: number;
		results: number;
	};
};

export type DaySummary = {
	service_date: string;
	service_date_label: string;
	cancel_count: number | null;
	is_today?: boolean;
};

export type LeaderboardRow = {
	discord_user_id: string;
	display_name: string | null;
	guess: number;
	delta: number;
	xp_gain: number;
	winner: boolean;
};

export type GlobalLeaderboardRow = Pick<LeaderboardRow, "discord_user_id" | "display_name"> & { xp: number };

export type DayPayload = {
	agency: string;
	agency_label: string;
	service_date: string;
	service_date_label: string;
	finalized: boolean;
	cancel_count: number | null;
	leaderboard: LeaderboardRow[];
};

export async function fetchLive(): Promise<LivePayload> {
	const res = await fetch(`${API}/api/live`);
	if (!res.ok) throw new Error(`live ${res.status}`);
	return res.json();
}

export async function fetchDays(future = 7): Promise<DaySummary[]> {
	const res = await fetch(`${API}/api/days?future=${future}`);
	if (!res.ok) throw new Error(`days ${res.status}`);
	const data = (await res.json()) as { days: DaySummary[] };
	return data.days;
}

export async function fetchDay(serviceDate: string): Promise<DayPayload> {
	const res = await fetch(
		`${API}/api/day?service_date=${encodeURIComponent(serviceDate)}`,
	);
	if (!res.ok && res.status !== 404) throw new Error(`day ${res.status}`);
	return res.json();
}

export async function fetchGlobalLeaderboard(): Promise<GlobalLeaderboardRow[]> {
	const res = await fetch(`${API}/api/leaderboard`);
	if (!res.ok) throw new Error(`leaderboard ${res.status}`);
	const data = (await res.json()) as { leaderboard: GlobalLeaderboardRow[] };
	return data.leaderboard;
}

export type WebUser = {
	id: string;
	username: string;
	name: string;
	provider: "discord" | "guest";
};

export function discordAuthStartUrl(): string {
	return `${API}/api/auth/start`;
}

export async function fetchWebUser(): Promise<WebUser | null> {
	const res = await fetch(`${API}/api/auth/me`, {
		headers: sessionHeaders(),
		credentials: "include",
	});
	if (res.status === 401) {
		try { localStorage.removeItem(SESSION_TOKEN_KEY); } catch {}
		return null;
	}
	if (!res.ok) throw new Error(`Could not check sign-in (${res.status}).`);
	return res.json();
}

export async function startGuestSession(username: string): Promise<void> {
	const res = await fetch(`${API}/api/auth/guest`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		credentials: "include",
		body: JSON.stringify({ username }),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error || `Could not start guest play (${res.status}).`);
	}
	const body = (await res.json()) as { session_token?: unknown };
	storeSessionToken(body.session_token);
}

export async function signOutOfWeb(): Promise<void> {
	const res = await fetch(`${API}/api/auth/logout`, {
		method: "POST",
		headers: sessionHeaders(),
		credentials: "include",
	});
	if (!res.ok) throw new Error(`Could not sign out (${res.status}).`);
	try { localStorage.removeItem(SESSION_TOKEN_KEY); } catch {}
}

export async function submitGuess(guess: number): Promise<void> {
	const res = await fetch(`${API}/api/guess`, {
		method: "POST",
		headers: sessionHeaders({ "Content-Type": "application/json" }),
		credentials: "include",
		body: JSON.stringify({ guess }),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error || `Guess submission failed (${res.status}).`);
	}
}

export type RiderStoryInput = {
	story: string;
	impact: string;
	route?: string;
	happened_on?: string;
	permission_to_quote: boolean;
	website: string;
	turnstile_token: string;
};

export async function submitRiderStory(story: RiderStoryInput): Promise<void> {
	const res = await fetch(`${API}/api/stories`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		credentials: "include",
		body: JSON.stringify(story),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error || `Could not send your story (${res.status}).`);
	}
}

export { API };
