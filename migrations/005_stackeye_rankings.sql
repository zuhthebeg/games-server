-- Only the hash of a random Stack Eye credential is persisted. No account linkage.
CREATE TABLE IF NOT EXISTS stackeye_devices (
    owner_hash TEXT PRIMARY KEY,
    alias TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(8)))),
    floors INTEGER NOT NULL,
    perfect_rate INTEGER NOT NULL,
    avg_ms INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_post_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS stackeye_devices_order ON stackeye_devices (floors DESC, perfect_rate DESC, updated_at, alias);
