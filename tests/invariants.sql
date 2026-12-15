-- Every row returned is a violation. Expected result on any database at any time: zero rows.
-- Shared by the integration tests, the load script and the runbook. $1 = event id.
WITH ev AS (SELECT $1::text AS id)
SELECT 'R1_seat_booked_twice' AS violation, bs.seat_id AS detail
  FROM booking_seats bs, ev WHERE bs.event_id = ev.id GROUP BY bs.seat_id HAVING count(*) > 1
UNION ALL
SELECT 'R1_seat_in_two_active_holds', hs.seat_id
  FROM hold_seats hs JOIN holds h ON h.id = hs.hold_id AND h.status = 'active', ev
 WHERE hs.event_id = ev.id GROUP BY hs.seat_id HAVING count(*) > 1
UNION ALL
SELECT 'R1_seat_held_and_booked', hs.seat_id
  FROM hold_seats hs JOIN holds h ON h.id = hs.hold_id AND h.status = 'active'
  JOIN booking_seats bs ON bs.event_id = hs.event_id AND bs.seat_id = hs.seat_id, ev
 WHERE hs.event_id = ev.id
UNION ALL
SELECT 'R2_user_has_two_active_holds', h.user_id
  FROM holds h, ev WHERE h.event_id = ev.id AND h.status = 'active' GROUP BY h.user_id HAVING count(*) > 1
UNION ALL
SELECT 'R3_active_hold_does_not_own_its_seats', h.id::text || ' ' || hs.seat_id
  FROM holds h JOIN hold_seats hs ON hs.hold_id = h.id
  JOIN seats s ON s.event_id = hs.event_id AND s.seat_id = hs.seat_id, ev
 WHERE h.event_id = ev.id AND h.status = 'active' AND s.hold_id IS DISTINCT FROM h.id
UNION ALL
SELECT 'hold_without_seats', h.id::text
  FROM holds h, ev WHERE h.event_id = ev.id AND NOT EXISTS (SELECT 1 FROM hold_seats hs WHERE hs.hold_id = h.id)
UNION ALL
SELECT 'R5_confirmed_hold_without_booking', h.id::text
  FROM holds h LEFT JOIN bookings b ON b.hold_id = h.id, ev
 WHERE h.event_id = ev.id AND h.status = 'confirmed' AND b.id IS NULL
UNION ALL
SELECT 'R5_booking_on_unconfirmed_hold', b.id::text
  FROM bookings b JOIN holds h ON h.id = b.hold_id, ev WHERE b.event_id = ev.id AND h.status <> 'confirmed'
UNION ALL
SELECT 'R5_booking_seats_differ_from_hold', b.id::text
  FROM bookings b, ev WHERE b.event_id = ev.id
   AND (SELECT array_agg(seat_id ORDER BY seat_id) FROM booking_seats WHERE booking_id = b.id)
       IS DISTINCT FROM (SELECT array_agg(seat_id ORDER BY seat_id) FROM hold_seats WHERE hold_id = b.hold_id)
UNION ALL
SELECT 'R5_booking_does_not_own_its_seats', bs.seat_id
  FROM booking_seats bs JOIN seats s ON s.event_id = bs.event_id AND s.seat_id = bs.seat_id, ev
 WHERE bs.event_id = ev.id AND s.booking_id IS DISTINCT FROM bs.booking_id
UNION ALL
SELECT 'R7_offered_entry_without_offer', w.id::text
  FROM waitlist_entries w LEFT JOIN holds h ON h.waitlist_entry_id = w.id, ev
 WHERE w.event_id = ev.id AND w.status = 'offered' AND h.id IS NULL
UNION ALL
SELECT 'R7_offer_on_entry_not_offered', w.id::text
  FROM waitlist_entries w JOIN holds h ON h.waitlist_entry_id = w.id, ev
 WHERE w.event_id = ev.id AND w.status <> 'offered'
UNION ALL
SELECT 'R7_offer_size_or_section_wrong', w.id::text
  FROM waitlist_entries w JOIN holds h ON h.waitlist_entry_id = w.id, ev
 WHERE w.event_id = ev.id AND (
       (SELECT count(*) FROM hold_seats hs WHERE hs.hold_id = h.id) <> w.seat_count
    OR EXISTS (SELECT 1 FROM hold_seats hs JOIN seats s ON s.event_id = hs.event_id AND s.seat_id = hs.seat_id
                WHERE hs.hold_id = h.id AND s.section <> w.section))
UNION ALL
SELECT 'R10_active_hold_without_expiry_work', h.id::text
  FROM holds h, ev WHERE h.event_id = ev.id AND h.status = 'active'
   AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.work_key = 'hold.expire:' || h.id AND o.completed_at IS NULL)
UNION ALL
SELECT 'R10_handoff_seat_without_allocation_work', s.seat_id
  FROM seats s, ev WHERE s.event_id = ev.id AND s.state = 'handoff'
   AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.type = 'waitlist.allocate' AND o.event_id = s.event_id
                     AND o.payload->>'section' = s.section AND o.completed_at IS NULL);
