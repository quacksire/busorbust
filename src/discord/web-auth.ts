import { exchangeCode } from "./linked-roles.ts";
import { getPlayerDisplayNames, upsertPlayerDisplayName } from "../db.ts";

const STATE_COOKIE = "bob_auth_state";
const SESSION_COOKIE = "bob_session";
const GUEST_COOKIE = "bob_guest";
const STATE_TTL = 600;
const SESSION_TTL = 60 * 60 * 24 * 7;
const GUEST_TTL = 60 * 60 * 24 * 365;

export type WebUser = {
	id: string;
	username: string;
	global_name: string | null;
	provider: "discord" | "guest";
};

function configuredWebOrigin(env: Env): string {
	return env.WEB_ORIGIN || "https://transitrid.ing";
}

export function configuredWebBaseUrl(env: Env): string {
	return env.WEB_BASE_URL || `${configuredWebOrigin(env)}/busorbust`;
}

function corsHeaders(request: Request, env: Env): Headers {
	const headers = new Headers({
		"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type, Authorization",
		"Access-Control-Allow-Credentials": "true",
		"Cache-Control": "no-store",
		Vary: "Origin",
	});
	const origin = request.headers.get("Origin");
	if (origin === configuredWebOrigin(env)) {
		headers.set("Access-Control-Allow-Origin", origin);
	}
	return headers;
}

export function webAuthOptions(request: Request, env: Env): Response {
	const headers = corsHeaders(request, env);
	headers.set("Access-Control-Max-Age", "86400");
	if (!headers.has("Access-Control-Allow-Origin")) {
		return new Response(null, { status: 403, headers });
	}
	return new Response(null, { status: 204, headers });
}

export function webAuthJson(request: Request, env: Env, data: unknown, status = 200): Response {
	const headers = corsHeaders(request, env);
	headers.set("Content-Type", "application/json; charset=utf-8");
	if (!headers.has("Access-Control-Allow-Origin")) {
		return new Response(JSON.stringify({ error: "Origin not allowed." }), {
			status: 403,
			headers,
		});
	}
	return new Response(JSON.stringify(data), { status, headers });
}

export function hasWebAuthState(url: URL): boolean {
	// The linked-roles callback predates web sign-in and does not send OAuth state.
	// Route only callbacks carrying state through the browser-session login flow.
	return url.searchParams.has("state");
}

function cookies(request: Request): Map<string, string> {
	return new Map(
		(request.headers.get("Cookie") ?? "")
			.split(";")
			.map((part) => part.trim().split(/=(.*)/s, 2))
			.filter(([name, value]) => Boolean(name) && value !== undefined)
			.map(([name, value]) => [name, decodeURIComponent(value)]),
	);
}

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
	const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function signature(env: Env, value: string): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(env.DISCORD_CLIENT_SECRET),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
	return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}

async function signedToken(env: Env, payload: Record<string, unknown>): Promise<string> {
	const data = base64Url(new TextEncoder().encode(JSON.stringify(payload)));
	return `${data}.${base64Url(await signature(env, data))}`;
}

async function verifyToken(env: Env, token: string): Promise<Record<string, unknown> | null> {
	const [data, sig, extra] = token.split(".");
	if (!data || !sig || extra !== undefined) return null;
	try {
		const key = await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode(env.DISCORD_CLIENT_SECRET),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["verify"],
		);
		const valid = await crypto.subtle.verify(
			"HMAC",
			key,
			fromBase64Url(sig),
			new TextEncoder().encode(data),
		);
		if (!valid) return null;
		const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(data))) as Record<string, unknown>;
		if (typeof payload.exp !== "number" || payload.exp < Date.now() / 1000) return null;
		return payload;
	} catch {
		return null;
	}
}

function secureCookie(name: string, value: string, maxAge: number): string {
	return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=None`;
}

function stateCookie(value: string): string {
	return `${STATE_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${STATE_TTL}; Secure; HttpOnly; SameSite=Lax`;
}

export async function beginWebAuth(request: Request, env: Env): Promise<Response> {
	// This endpoint must be a top-level navigation so Safari stores the state cookie first-party.
	const state = base64Url(crypto.getRandomValues(new Uint8Array(32)));
	const redirectUri = `${new URL(request.url).origin}/oauth/callback`;
	const authorize = new URL("https://discord.com/oauth2/authorize");
	authorize.searchParams.set("client_id", env.DISCORD_APPLICATION_ID);
	authorize.searchParams.set("redirect_uri", redirectUri);
	authorize.searchParams.set("response_type", "code");
	authorize.searchParams.set("scope", "identify");
	authorize.searchParams.set("state", state);
	return new Response(null, {
		status: 302,
		headers: {
			Location: authorize.toString(),
			"Set-Cookie": stateCookie(state),
			"Cache-Control": "no-store",
		},
	});
}

export async function completeWebAuth(
	request: Request,
	env: Env,
	url: URL,
): Promise<Response> {
	const state = url.searchParams.get("state");
	const storedState = cookies(request).get(STATE_COOKIE);
	const clearState = `${STATE_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=None`;
	const fail = (reason: string, status = 400) => {
		console.error("Discord web sign-in failed", reason);
		return new Response("Discord sign-in could not be completed. Return to Bus or Bust and try again.", {
			status,
			headers: { "Set-Cookie": clearState, "Cache-Control": "no-store" },
		});
	};
	if (!state || !storedState || state !== storedState) return fail("state_mismatch");
	if (url.searchParams.get("iss") && url.searchParams.get("iss") !== "https://discord.com") return fail("issuer_mismatch");
	const code = url.searchParams.get("code");
	if (!code) return fail("missing_code");

	const token = await exchangeCode(env, code, `${url.origin}/oauth/callback`);
	if (!token) return fail("token_exchange");
	const profileResponse = await fetch("https://discord.com/api/v10/users/@me", {
		headers: { Authorization: `Bearer ${token.access_token}` },
	});
	if (!profileResponse.ok) return fail("profile_request");
	const profile = (await profileResponse.json()) as {
		id?: string;
		username?: string;
		global_name?: string | null;
	};
	if (!profile.id || !profile.username) return fail("profile_missing_fields");
	const now = Math.floor(Date.now() / 1000);
	const session = await signedToken(env, {
		id: profile.id,
		username: profile.username,
		global_name: profile.global_name ?? null,
		provider: "discord",
		exp: now + SESSION_TTL,
	});
	const headers = new Headers({
		// Keep the session out of the request URL; the app consumes this fragment before rendering.
		Location: `${configuredWebBaseUrl(env).replace(/\/+$/, "")}/#discord_session=${encodeURIComponent(session)}`,
		"Cache-Control": "no-store",
	});
	headers.append("Set-Cookie", clearState);
	headers.append("Set-Cookie", secureCookie(SESSION_COOKIE, session, SESSION_TTL));
	return new Response(null, {
		status: 302,
		headers,
	});
}

export async function currentWebUser(request: Request, env: Env): Promise<WebUser | null> {
	const authorization = request.headers.get("Authorization") ?? "";
	const bearerSession = authorization.startsWith("Bearer ")
		? authorization.slice("Bearer ".length)
		: null;
	const sessions = [bearerSession, cookies(request).get(SESSION_COOKIE)].filter(
		(value): value is string => Boolean(value),
	);
	for (const session of sessions) {
		const payload = await verifyToken(env, session);
		if (
			payload &&
			typeof payload.id === "string" &&
			typeof payload.username === "string" &&
			(typeof payload.global_name === "string" || payload.global_name === null) &&
			(payload.provider === undefined || payload.provider === "discord" || payload.provider === "guest")
		) {
			return {
				id: payload.id,
				username: payload.username,
				global_name: payload.global_name,
				provider: payload.provider === "guest" ? "guest" : "discord",
			};
		}
	}
	const guestId = cookies(request).get(GUEST_COOKIE);
	if (!guestId || !/^guest_[0-9a-f-]{36}$/i.test(guestId)) return null;
	return { id: guestId, username: "", global_name: null, provider: "guest" };
}

export async function handleWebAuthMe(request: Request, env: Env): Promise<Response> {
	const user = await currentWebUser(request, env);
	if (!user) return webAuthJson(request, env, { error: "Not signed in." }, 401);
	const storedName = user.provider === "guest"
		? (await getPlayerDisplayNames(env.HISTORY, [user.id])).get(user.id)
		: undefined;
	return webAuthJson(request, env, {
		id: user.id,
		username: user.username,
		name: storedName || user.global_name || user.username || "Guest player",
		provider: user.provider,
	});
}

export async function handleGuestLogin(request: Request, env: Env): Promise<Response> {
	if (request.headers.get("Origin") !== configuredWebOrigin(env)) {
		return webAuthJson(request, env, { error: "Origin not allowed." }, 403);
	}
	let body: { username?: unknown };
	try {
		body = await request.json();
	} catch {
		return webAuthJson(request, env, { error: "Enter a username to continue." }, 400);
	}
	if (typeof body.username !== "string") {
		return webAuthJson(request, env, { error: "Enter a username to continue." }, 400);
	}
	const name = body.username.trim().replace(/\s+/gu, " ");
	const length = [...name].length;
	if (length < 2 || length > 24 || /[\u0000-\u001f\u007f]/u.test(name)) {
		return webAuthJson(request, env, { error: "Use a username between 2 and 24 characters." }, 400);
	}
	const id = `guest_${crypto.randomUUID()}`;
	await upsertPlayerDisplayName(env.HISTORY, id, name);
	const session = await signedToken(env, {
		id,
		username: name,
		global_name: null,
		provider: "guest",
		exp: Math.floor(Date.now() / 1000) + GUEST_TTL,
	});
	const response = webAuthJson(request, env, { ok: true, id, name, provider: "guest", session_token: session });
	response.headers.set("Set-Cookie", secureCookie(GUEST_COOKIE, id, GUEST_TTL));
	return response;
}

export function handleWebAuthLogout(request: Request, env: Env): Response {
	if (request.headers.get("Origin") !== configuredWebOrigin(env)) {
		return webAuthJson(request, env, { error: "Origin not allowed." }, 403);
	}
	const response = webAuthJson(request, env, { ok: true });
	response.headers.set("Set-Cookie", `${SESSION_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=None`);
	response.headers.append("Set-Cookie", `${GUEST_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=None`);
	return response;
}
