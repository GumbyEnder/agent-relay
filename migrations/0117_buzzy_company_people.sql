-- The people in a company, and the boards shared with it (owner, 2026-12-25: "there is a company in
-- which you can share what you know with a company or a group of people"). See
-- src/lib/buzzy/companyPeople.ts and boardSharing.ts.
--
-- Being in a company is not being on the owner's team account (0037): it lets nobody into the
-- account. They see the boards that are shared with that company, and nothing else.
CREATE TABLE IF NOT EXISTS buzzy_company_people (
  id             TEXT PRIMARY KEY,
  company_id     TEXT NOT NULL REFERENCES buzzy_companies (id) ON DELETE CASCADE,
  -- Whose company it is, and who was added to it. member_user_id is there once they said yes.
  owner_user_id  TEXT NOT NULL,
  email          TEXT NOT NULL,
  member_user_id TEXT,
  -- The invitation: gone once it is used.
  token          TEXT UNIQUE,
  expires_at     TIMESTAMPTZ,
  invited_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  joined_at      TIMESTAMPTZ,
  UNIQUE (company_id, email)
);
CREATE INDEX IF NOT EXISTS buzzy_company_people_member ON buzzy_company_people (member_user_id) WHERE member_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS buzzy_company_people_owner ON buzzy_company_people (owner_user_id);

-- One row for each company a board is shared with. The board's public name stays in
-- buzzy_board_sharing (0111), as for the other ways.
CREATE TABLE IF NOT EXISTS buzzy_board_companies (
  user_id    TEXT NOT NULL,
  session_id TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES buzzy_companies (id) ON DELETE CASCADE,
  shared_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, session_id, company_id)
);
CREATE INDEX IF NOT EXISTS buzzy_board_companies_company ON buzzy_board_companies (company_id);
