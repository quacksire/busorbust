CREATE TABLE rider_stories (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	story TEXT NOT NULL,
	impact TEXT NOT NULL,
	route TEXT,
	happened_on TEXT,
	permission_to_quote INTEGER NOT NULL DEFAULT 0,
	status TEXT NOT NULL DEFAULT 'new',
	submitted_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX rider_stories_status_submitted_idx
	ON rider_stories (status, submitted_at DESC);
