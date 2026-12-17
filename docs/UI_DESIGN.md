# Web page design: "Poster"

Approved on 2026-12-16. What the page must do is in [SPEC section 8](../SPEC.md#8-web-page); this file says how it looks and why. The API, the booking rules and the database are not part of it.

## Why it changed

The first page stacked the five sections in one column inside a scrolling box. Half of the map was empty, a phone cut off seat 10 of every row, 500 dark outlines had the same weight as the buttons, and the waitlist took as much room as the seats being booked.

## Approaches considered

| Look | Trade-off |
|---|---|
| **Poster** (chosen) | A bold orange header, a quiet white map. The character sits where nobody has to work |
| Daylight | White and blue. Very clear, but could be any booking page |
| Dusk | Dark and atmospheric, but harder to read outdoors on a phone |

## Decisions

- **Colour has a job.** Orange: the event and the stage. Violet: a free seat. Red: the choice being made. Green: yours. Grey: not available. Ink: text and the main button. Each seat state also has its own shape or icon.
- **One typeface, Alexandria,** drawn for Latin and Arabic together. It is an npm package, so the browser never calls another host.
- **The whole venue in one view** on a wide screen: A, B and C in front, D and E behind. The data does not say where sections stand, so this arrangement is an assumption (`globals.css`, `.sections`).
- **A phone shows one section at a time,** chosen on a small plan of the venue. All 10 seats of a row fit, so nothing scrolls sideways. A seat is as wide as the screen allows (about 33 px at 375 px) and 40 px high, with no dead space between seats.
- **The next step is always in reach.** Beside the map on a wide screen; on a phone the selection, and then the held seats with their countdown, stay at the bottom edge.
- **The waitlist is one line** until a section is full or the person is on a list. Then it opens by itself.
- **Motion is short and only explains a change.** It is off when the system asks for reduced motion.

## Accessibility

Text contrast is at least 4.5:1, and seat fills and icons at least 3:1. Every control works with the keyboard and shows its focus. The map is one tab stop with arrow keys. Arabic mirrors the page, but seat numbers and ids stay left to right.
