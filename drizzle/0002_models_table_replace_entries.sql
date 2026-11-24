DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE models (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  name text NOT NULL,
  data text NOT NULL,
  updated_at integer NOT NULL
);
