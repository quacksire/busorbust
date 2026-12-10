export type Player = {
	discord_user_id: string;
	xp: number;
	daily_streak: number;
	last_guess_date: string | null;
	last_win_date: string | null;
	display_name: string | null;
};

export type Guess = {
	service_date: string;
	agency: string;
	discord_user_id: string;
	guess: number;
	display_name?: string | null;
};

export type GuildSettings = {
	guild_id: string;
	winner_channel_id: string | null;
	winner_role_id: string | null;
	start_message_id: string | null;
	agency: string;
};

export type RiderStoryStatus = "new" | "reviewed" | "approved" | "archived";

export type RiderStory = {
	id: number;
	story: string;
	impact: string;
	route: string | null;
	happened_on: string | null;
	permission_to_quote: number;
	status: RiderStoryStatus;
	submitted_at: string;
};

export async function insertRiderStory(
	db: D1Database,
	story: {
		story: string;
		impact: string;
		route: string | null;
		happenedOn: string | null;
		permissionToQuote: boolean;
	},
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO rider_stories (story, impact, route, happened_on, permission_to_quote)
			 VALUES (?, ?, ?, ?, ?)`,
		)
		.bind(
			story.story,
			story.impact,
			story.route,
			story.happenedOn,
			story.permissionToQuote ? 1 : 0,
		)
		.run();
}

export async function listRiderStories(
	db: D1Database,
	status: RiderStoryStatus | "all" = "new",
	limit = 100,
): Promise<RiderStory[]> {
	const boundedLimit = Math.min(200, Math.max(1, Math.floor(limit)));
	const statement = status === "all"
		? db.prepare(
				`SELECT id, story, impact, route, happened_on, permission_to_quote, status, submitted_at
				 FROM rider_stories ORDER BY submitted_at DESC LIMIT ?`,
			)
			.bind(boundedLimit)
		: db.prepare(
				`SELECT id, story, impact, route, happened_on, permission_to_quote, status, submitted_at
				 FROM rider_stories WHERE status = ? ORDER BY submitted_at DESC LIMIT ?`,
			)
			.bind(status, boundedLimit);
	const { results } = await statement.all<RiderStory>();
	return results ?? [];
}

export async function updateRiderStoryStatus(
	db: D1Database,
	id: number,
	status: RiderStoryStatus,
): Promise<boolean> {
	const result = await db
		.prepare(`UPDATE rider_stories SET status = ? WHERE id = ?`)
		.bind(status, id)
		.run();
	return result.meta.changes > 0;
}

export async function getRiderStoryQuotePermission(
	db: D1Database,
	id: number,
): Promise<boolean | null> {
	const row = await db
		.prepare(`SELECT permission_to_quote FROM rider_stories WHERE id = ?`)
		.bind(id)
		.first<{ permission_to_quote: number }>();
	return row ? row.permission_to_quote === 1 : null;
}

export async function getGuess(
	db: D1Database,
	opts: { serviceDate: string; agency: string; userId: string },
): Promise<Guess | null> {
	return (
		(await db
			.prepare(
				`SELECT service_date, agency, discord_user_id, guess
         FROM guesses
         WHERE service_date = ? AND agency = ? AND discord_user_id = ?`,
			)
			.bind(opts.serviceDate, opts.agency, opts.userId)
			.first<Guess>()) ?? null
	);
}

/** Insert-only. Returns false if already locked in for this round. */
export async function insertGuess(
	db: D1Database,
	opts: {
		serviceDate: string;
		agency: string;
		userId: string;
		guess: number;
	},
): Promise<boolean> {
	const existing = await getGuess(db, opts);
	if (existing) return false;
	await db
		.prepare(
			`INSERT INTO guesses (service_date, agency, discord_user_id, guess)
       VALUES (?, ?, ?, ?)`,
		)
		.bind(opts.serviceDate, opts.agency, opts.userId, opts.guess)
		.run();
	return true;
}

export async function touchPlayerGuess(
	db: D1Database,
	userId: string,
	serviceDate: string,
	previousDate: string,
	xpGuess: number,
): Promise<Player> {
	const existing = await db
		.prepare(`SELECT * FROM players WHERE discord_user_id = ?`)
		.bind(userId)
		.first<Player>();

	let streak = 1;
	let xp = xpGuess;
	if (existing) {
		xp = existing.xp + xpGuess;
		if (existing.last_guess_date === serviceDate) {
			// already guessed today: don't double-count streak/xp
			streak = existing.daily_streak;
			xp = existing.xp;
		} else if (existing.last_guess_date === previousDate) {
			streak = existing.daily_streak + 1;
		} else {
			streak = 1;
		}
	}

	await db
		.prepare(
			`INSERT INTO players (discord_user_id, xp, daily_streak, last_guess_date, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(discord_user_id) DO UPDATE SET
         xp = ?,
         daily_streak = ?,
         last_guess_date = ?,
         updated_at = datetime('now')`,
		)
		.bind(userId, xp, streak, serviceDate, xp, streak, serviceDate)
		.run();

	return {
		discord_user_id: userId,
		xp,
		daily_streak: streak,
		last_guess_date: serviceDate,
		last_win_date: existing?.last_win_date ?? null,
		display_name: existing?.display_name ?? null,
	};
}

/** Persist Discord display name for web leaderboards. */
export async function upsertPlayerDisplayName(
	db: D1Database,
	userId: string,
	displayName: string,
): Promise<void> {
	const name = displayName.trim();
	if (!name) return;
	await db
		.prepare(
			`INSERT INTO players (discord_user_id, xp, daily_streak, display_name, updated_at)
       VALUES (?, 0, 0, ?, datetime('now'))
       ON CONFLICT(discord_user_id) DO UPDATE SET
         display_name = excluded.display_name,
         updated_at = datetime('now')`,
		)
		.bind(userId, name)
		.run();
}

export async function getPlayerDisplayNames(
	db: D1Database,
	userIds: string[],
): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	if (userIds.length === 0) return out;
	const unique = [...new Set(userIds)];
	// D1 bind limit is fine for a day's guess list
	const placeholders = unique.map(() => "?").join(",");
	const { results } = await db
		.prepare(
			`SELECT discord_user_id, display_name FROM players
       WHERE discord_user_id IN (${placeholders})
         AND display_name IS NOT NULL AND display_name != ''`,
		)
		.bind(...unique)
		.all<{ discord_user_id: string; display_name: string }>();
	for (const row of results ?? []) {
		out.set(row.discord_user_id, row.display_name);
	}
	return out;
}

export type GlobalLeaderboardEntry = {
	discord_user_id: string;
	display_name: string | null;
	xp: number;
};

export async function listGlobalLeaderboard(
	db: D1Database,
	limit = 100,
): Promise<GlobalLeaderboardEntry[]> {
	const { results } = await db
		.prepare(
			`SELECT discord_user_id, display_name, xp FROM players
       WHERE xp > 0
       ORDER BY xp DESC, last_win_date DESC, discord_user_id ASC
       LIMIT ?`,
		)
		.bind(limit)
		.all<GlobalLeaderboardEntry>();
	return results ?? [];
}

export async function listGuesses(
	db: D1Database,
	serviceDate: string,
	agency: string,
): Promise<Guess[]> {
	const { results } = await db
		.prepare(
			`SELECT g.service_date, g.agency, g.discord_user_id, g.guess,
              p.display_name AS display_name
       FROM guesses g
       LEFT JOIN players p ON p.discord_user_id = g.discord_user_id
       WHERE g.service_date = ? AND g.agency = ?`,
		)
		.bind(serviceDate, agency)
		.all<Guess>();
	return results ?? [];
}

export async function saveCancelTotal(
	db: D1Database,
	serviceDate: string,
	agency: string,
	cancelCount: number,
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO cancellation_totals (service_date, agency, cancel_count, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(service_date, agency) DO UPDATE SET
         cancel_count = excluded.cancel_count,
         updated_at = datetime('now')`,
		)
		.bind(serviceDate, agency, cancelCount)
		.run();
}

export async function getCancelTotal(
	db: D1Database,
	serviceDate: string,
	agency: string,
): Promise<number | null> {
	const row = await db
		.prepare(
			`SELECT cancel_count FROM cancellation_totals
       WHERE service_date = ? AND agency = ?`,
		)
		.bind(serviceDate, agency)
		.first<{ cancel_count: number }>();
	return row?.cancel_count ?? null;
}

export type CancelTotalRow = {
	service_date: string;
	agency: string;
	cancel_count: number;
};

export async function listRecentCancelTotals(
	db: D1Database,
	agency: string,
	limit = 14,
): Promise<CancelTotalRow[]> {
	const { results } = await db
		.prepare(
			`SELECT service_date, agency, cancel_count
       FROM cancellation_totals
       WHERE agency = ?
       ORDER BY service_date DESC
       LIMIT ?`,
		)
		.bind(agency, limit)
		.all<CancelTotalRow>();
	return results ?? [];
}

/** Earliest service day we have history for (totals or guesses). */
export async function getEarliestServiceDate(
	db: D1Database,
	agency: string,
): Promise<string | null> {
	const row = await db
		.prepare(
			`SELECT MIN(service_date) AS service_date FROM (
         SELECT service_date FROM cancellation_totals WHERE agency = ?
         UNION ALL
         SELECT service_date FROM guesses WHERE agency = ?
       )`,
		)
		.bind(agency, agency)
		.first<{ service_date: string | null }>();
	return row?.service_date ?? null;
}

export async function addPlayerXp(
	db: D1Database,
	userId: string,
	xpGain: number,
	opts?: { winDate?: string },
): Promise<Player> {
	const existing = await db
		.prepare(`SELECT * FROM players WHERE discord_user_id = ?`)
		.bind(userId)
		.first<Player>();

	const xp = (existing?.xp ?? 0) + xpGain;
	const streak = existing?.daily_streak ?? 1;
	const lastWin = opts?.winDate ?? existing?.last_win_date ?? null;

	await db
		.prepare(
			`INSERT INTO players (discord_user_id, xp, daily_streak, last_win_date, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(discord_user_id) DO UPDATE SET
         xp = ?,
         last_win_date = COALESCE(?, last_win_date),
         updated_at = datetime('now')`,
		)
		.bind(userId, xp, streak, lastWin, xp, opts?.winDate ?? null)
		.run();

	return {
		discord_user_id: userId,
		xp,
		daily_streak: streak,
		last_guess_date: existing?.last_guess_date ?? null,
		last_win_date: lastWin,
		display_name: existing?.display_name ?? null,
	};
}

export async function getPlayer(
	db: D1Database,
	userId: string,
): Promise<Player | null> {
	return (
		(await db
			.prepare(`SELECT * FROM players WHERE discord_user_id = ?`)
			.bind(userId)
			.first<Player>()) ?? null
	);
}

export async function getGuildSettings(
	db: D1Database,
	guildId: string,
): Promise<GuildSettings | null> {
	return (
		(await db
			.prepare(`SELECT * FROM guild_settings WHERE guild_id = ?`)
			.bind(guildId)
			.first<GuildSettings>()) ?? null
	);
}

export async function setWinnerChannel(
	db: D1Database,
	guildId: string,
	channelId: string,
	agency: string,
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO guild_settings (guild_id, winner_channel_id, agency, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(guild_id) DO UPDATE SET
         winner_channel_id = excluded.winner_channel_id,
         agency = excluded.agency,
         updated_at = datetime('now')`,
		)
		.bind(guildId, channelId, agency)
		.run();
}

export async function setStartMessageId(
	db: D1Database,
	guildId: string,
	messageId: string,
): Promise<void> {
	await db
		.prepare(
			`UPDATE guild_settings
       SET start_message_id = ?, updated_at = datetime('now')
       WHERE guild_id = ?`,
		)
		.bind(messageId, guildId)
		.run();
}

export async function listGuildsWithChannels(
	db: D1Database,
): Promise<GuildSettings[]> {
	const { results } = await db
		.prepare(
			`SELECT * FROM guild_settings WHERE winner_channel_id IS NOT NULL`,
		)
		.all<GuildSettings>();
	return results ?? [];
}

export async function saveLinkedTokens(
	db: D1Database,
	userId: string,
	accessToken: string,
	refreshToken: string | null,
	expiresAt: number | null,
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO linked_role_tokens (discord_user_id, access_token, refresh_token, expires_at, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(discord_user_id) DO UPDATE SET
         access_token = excluded.access_token,
         refresh_token = excluded.refresh_token,
         expires_at = excluded.expires_at,
         updated_at = datetime('now')`,
		)
		.bind(userId, accessToken, refreshToken, expiresAt)
		.run();
}

export async function getLinkedTokens(
	db: D1Database,
	userId: string,
): Promise<{
	access_token: string;
	refresh_token: string | null;
	expires_at: number | null;
} | null> {
	return (
		(await db
			.prepare(
				`SELECT access_token, refresh_token, expires_at
         FROM linked_role_tokens WHERE discord_user_id = ?`,
			)
			.bind(userId)
			.first()) ?? null
	);
}
