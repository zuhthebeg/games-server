CREATE TABLE IF NOT EXISTS wh_puzzles (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 id TEXT NOT NULL UNIQUE,
 maker TEXT NOT NULL,
 quota TEXT NOT NULL,
 created INTEGER NOT NULL,
 answer TEXT NOT NULL,
 hint TEXT NOT NULL,
 heat INTEGER NOT NULL,
 listed INTEGER NOT NULL,
 closed INTEGER NOT NULL DEFAULT 0,
 solves INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS wh_recent ON wh_puzzles(listed,closed,seq);
CREATE INDEX IF NOT EXISTS wh_owner ON wh_puzzles(maker,closed,seq);
CREATE INDEX IF NOT EXISTS wh_quota ON wh_puzzles(quota,created);
CREATE TABLE IF NOT EXISTS wh_solves (
 puzzle TEXT NOT NULL,
 player TEXT NOT NULL,
 PRIMARY KEY (puzzle,player)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS wh_count AFTER INSERT ON wh_solves
BEGIN
 UPDATE wh_puzzles SET solves=solves+1 WHERE id=NEW.puzzle;
END;
