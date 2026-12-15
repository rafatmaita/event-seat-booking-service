-- Proposed schema (Phase 0). Becomes the first versioned migration in task C01.
-- Executed against PostgreSQL 18.7 by the Phase 0 design probe; see evidence/phase0-design-probe.txt.

-- Names may be Arabic and char_length() must count characters, so refuse a non-UTF-8 database.
DO $$ BEGIN
  IF current_setting('server_encoding') <> 'UTF8' THEN RAISE EXCEPTION 'database encoding must be UTF8'; END IF;
END $$;

CREATE TABLE events (
  id        text        PRIMARY KEY,
  name      text        NOT NULL,
  starts_at timestamptz NOT NULL,
  timezone  text        NOT NULL
);

CREATE TABLE waitlist_entries (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  seq        bigint      GENERATED ALWAYS AS IDENTITY UNIQUE,   -- FIFO order; assigned under the event lock
  event_id   text        NOT NULL REFERENCES events (id),
  user_id    text        NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
  section    text        NOT NULL CHECK (section IN ('A','B','C','D','E')),
  seat_count int         NOT NULL CHECK (seat_count BETWEEN 1 AND 6),
  status     text        NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','offered','cancelled')),
  joined_at  timestamptz NOT NULL,
  UNIQUE (event_id, user_id, id)
);
CREATE UNIQUE INDEX waitlist_one_waiting_per_section
  ON waitlist_entries (event_id, user_id, section) WHERE status = 'waiting';
CREATE INDEX waitlist_fifo ON waitlist_entries (event_id, section, seq) WHERE status = 'waiting';

CREATE TABLE holds (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          text        NOT NULL REFERENCES events (id),
  user_id           text        NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
  status            text        NOT NULL DEFAULT 'active'
                                CHECK (status IN ('active','confirmed','expired','cancelled')),
  created_at        timestamptz NOT NULL,
  expires_at        timestamptz NOT NULL,
  ended_at          timestamptz,
  waitlist_entry_id uuid        UNIQUE,                                          -- R7: one offer per entry
  CONSTRAINT hold_lasts_ten_minutes CHECK (expires_at = created_at + interval '10 minutes'),  -- R4
  CONSTRAINT hold_ended_at_matches  CHECK ((status = 'active') = (ended_at IS NULL)),
  UNIQUE (id, status),
  UNIQUE (id, event_id),
  UNIQUE (event_id, user_id, id),
  FOREIGN KEY (event_id, user_id, waitlist_entry_id) REFERENCES waitlist_entries (event_id, user_id, id)
);
CREATE UNIQUE INDEX holds_one_active_per_user ON holds (event_id, user_id) WHERE status = 'active';  -- R2
CREATE INDEX holds_active_deadline ON holds (expires_at) WHERE status = 'active';

CREATE TABLE bookings (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  hold_id      uuid        NOT NULL UNIQUE,                                      -- R5: a hold is booked at most once
  hold_status  text        NOT NULL DEFAULT 'confirmed' CHECK (hold_status = 'confirmed'),
  event_id     text        NOT NULL,
  user_id      text        NOT NULL,
  confirmed_at timestamptz NOT NULL,
  UNIQUE (id, event_id),
  FOREIGN KEY (event_id, user_id, hold_id) REFERENCES holds (event_id, user_id, id),
  FOREIGN KEY (hold_id, hold_status) REFERENCES holds (id, status)               -- booking implies hold confirmed
);
CREATE INDEX bookings_by_user ON bookings (user_id, confirmed_at);

-- Canonical ownership. One row per seat and one state column, so a seat cannot have two owners (R1).
CREATE TABLE seats (
  event_id    text NOT NULL REFERENCES events (id),
  seat_id     text NOT NULL,
  section     text NOT NULL CHECK (section IN ('A','B','C','D','E')),
  row_no      int  NOT NULL CHECK (row_no BETWEEN 1 AND 10),
  seat_no     int  NOT NULL CHECK (seat_no BETWEEN 1 AND 10),
  state       text NOT NULL DEFAULT 'free' CHECK (state IN ('free','held','handoff','booked')),
  hold_id     uuid,
  booking_id  uuid,
  hold_status text GENERATED ALWAYS AS (CASE WHEN hold_id IS NOT NULL THEN 'active' END) STORED,
  PRIMARY KEY (event_id, seat_id),
  UNIQUE (event_id, section, row_no, seat_no),
  CONSTRAINT seat_id_matches_position CHECK (seat_id = section || '-' || row_no || '-' || seat_no),
  CONSTRAINT seat_owner_matches_state CHECK (
       (state IN ('free','handoff') AND hold_id IS NULL     AND booking_id IS NULL)
    OR (state = 'held'              AND hold_id IS NOT NULL AND booking_id IS NULL)
    OR (state = 'booked'            AND hold_id IS NULL     AND booking_id IS NOT NULL))
);

-- Historical membership: which seats a hold or booking covered, kept after release.
CREATE TABLE hold_seats (
  hold_id  uuid NOT NULL,
  event_id text NOT NULL,
  seat_id  text NOT NULL,
  PRIMARY KEY (hold_id, event_id, seat_id),
  FOREIGN KEY (hold_id, event_id) REFERENCES holds (id, event_id),               -- no seats from another event
  FOREIGN KEY (event_id, seat_id) REFERENCES seats (event_id, seat_id)
);
CREATE TABLE booking_seats (
  booking_id uuid NOT NULL,
  event_id   text NOT NULL,
  seat_id    text NOT NULL,
  PRIMARY KEY (booking_id, event_id, seat_id),
  UNIQUE (event_id, seat_id),                                                    -- R1: second, independent defence
  FOREIGN KEY (booking_id, event_id) REFERENCES bookings (id, event_id),
  FOREIGN KEY (event_id, seat_id) REFERENCES seats (event_id, seat_id)
);

-- A held seat must belong to an ACTIVE hold that lists it; a booked seat to a booking that lists it.
ALTER TABLE seats
  ADD CONSTRAINT held_seat_has_active_hold FOREIGN KEY (hold_id, hold_status) REFERENCES holds (id, status)
    DEFERRABLE INITIALLY DEFERRED,   -- checked at commit: confirm must flip the hold before it can insert the booking
  ADD CONSTRAINT held_seat_is_member       FOREIGN KEY (hold_id, event_id, seat_id) REFERENCES hold_seats (hold_id, event_id, seat_id),
  ADD CONSTRAINT booked_seat_is_member     FOREIGN KEY (booking_id, event_id, seat_id) REFERENCES booking_seats (booking_id, event_id, seat_id);
CREATE INDEX seats_by_hold ON seats (hold_id) WHERE hold_id IS NOT NULL;
CREATE INDEX seats_allocatable ON seats (event_id, section, row_no, seat_no) WHERE state IN ('free','handoff');

CREATE TABLE idempotency_records (
  user_id         text        NOT NULL,
  key             text        NOT NULL CHECK (char_length(key) BETWEEN 1 AND 255),
  fingerprint     text        NOT NULL,
  response_status int         NOT NULL,
  response_body   text        NOT NULL,        -- text, not jsonb: jsonb reorders keys and would change the replay
  created_at      timestamptz NOT NULL,
  expires_at      timestamptz NOT NULL,
  PRIMARY KEY (user_id, key),
  CHECK (expires_at = created_at + interval '24 hours')
);
CREATE INDEX idempotency_expiry ON idempotency_records (expires_at);

-- Transactional outbox and consumer dedup in one row. completed_at is written in the same
-- transaction as the business effect, so "published but never processed" stays visible.
CREATE TABLE outbox (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),             -- AMQP messageId, stable across retries
  work_key        text        NOT NULL UNIQUE,                                   -- hold.expire:<holdId> | waitlist.allocate:<cause>:<section>
  type            text        NOT NULL CHECK (type IN ('hold.expire','waitlist.allocate')),
  schema_version  int         NOT NULL DEFAULT 1,
  event_id        text        NOT NULL,
  payload         jsonb       NOT NULL,
  correlation_id  text,
  created_at      timestamptz NOT NULL,
  available_at    timestamptz NOT NULL,
  claimed_until   timestamptz,
  resend_count    int         NOT NULL DEFAULT 0,                                -- raised only by the reconciler
  published_at    timestamptz,
  completed_at    timestamptz,
  last_error      text
);
CREATE INDEX outbox_due       ON outbox (available_at) WHERE published_at IS NULL AND completed_at IS NULL;
CREATE INDEX outbox_in_flight ON outbox (published_at) WHERE published_at IS NOT NULL AND completed_at IS NULL;
