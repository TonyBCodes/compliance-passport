# Pennsylvania food truck rule pack (v0.2 draft)

Written Monday, Dec 14, 2026 (US Eastern). This note explains how the pack
in `rule-packs/us-pa-food-truck/pa-food-truck-v0.2.yaml` is organized and
lists what is still unknown. The pack file itself has a comment on every
rule; read this first for the big picture.

## The trap this pack is built around

Pennsylvania has **no single food truck license that works everywhere**.
The state Department of Agriculture (PDA) licenses most of the state, but
these departments license their own areas and do not accept each other's
licenses or PDA's ("no reciprocity"):

- 7 county health departments: Allegheny, Bucks, Chester, Delaware, Erie,
  Montgomery, Philadelphia
- 4 city health bureaus: Allentown, Bethlehem, Wilkes-Barre, York
- about 97 smaller local health departments (PDA's 2024 list), for example
  Reading, Harrisburg, Scranton and State College

So a truck needs one food license **per health department it sells in**,
and an event organizer wants the one for the **event's** address.

## Three layers and three subjects

| Layer | Examples | Held by |
|---|---|---|
| 1. Statewide | Sales tax license, W-9 (owner statement only), general liability, workers' comp; food manager certificate for Type 3 and 4 trucks, registration, inspection, auto insurance | business or vehicle |
| 2. Health jurisdiction | PDA plan review and license; one license rule for each county and city department; one catch-all for the ~97 local ones; Philadelphia's business-level license chain from v0.1 | vehicle (Philadelphia: business) |
| 3. Municipal and event | Commissary agreement, extinguisher and hood-suppression records, Bethlehem fire permit, Pittsburgh vending license and 2027 fire inspection; the organizer's packet | vehicle, business, and **event_booking** |

An **event_booking** is one truck's spot at one event. The organizer's
vendor form becomes the booking's `organizer_asks` list, and each packet
line applies only if it was asked for. `event.packet_complete` bundles the
lines, so the owner and the organizer both see one answer: "is the packet
complete?" Example (Allegheny County Parks): W-9, sales tax license, health
permit, insurance.

## Working around change 8 (links across subject kinds, and places)

- **Packet lines reuse credential types.** `event.sales_tax_license` is
  proved by a `pa.business.sales_tax_license` credential. The app attaches
  the business's existing record to the booking, and the line is met. When
  change 8 lands, these become real links and the copy step goes away.
- **Conditions already read across links.** The food manager rule reads
  `related.owned_by.nonprofit_operator` to apply PDA's nonprofit exemption.
- **Places are list attributes for now.** `health_jurisdictions` and
  `municipalities` are filled in by the owner. The business and the truck
  each carry a copy, because one cannot yet read the other's list for a
  `depends_on`.

## Verification status

Read at the official source on Dec 14, 2026: PDA mobile license page and
Mobile Food Facility Operation Guide (REV 03/2022), PDA food employee
certification page, PDA local health department list (2024), PA Department
of Health list of county and city health departments, Allegheny County
Health Department mobile page, City of Pittsburgh vending page, City of
Bethlehem food truck packet, City of Philadelphia food safety certificate
page, PA business hub sales tax page.

Marked **NOT RE-CHECKED** in the pack (from the owner's research or the
stress test only): Philadelphia's license chain, Lower Gwynedd, Warwick,
Abington, West Chester and Hanover examples, Allegheny County Parks packet,
prepared-food taxability, workers' comp statute, vehicle code rules.

## Biggest open gaps (full list: each rule's `gaps`)

1. Bucks, Chester, Delaware, Erie, Montgomery, Allentown, Bethlehem (health),
   Wilkes-Barre and York: license terms, plan review and fees not researched.
2. The ~97 local health departments are one catch-all rule.
3. Sales tax license renewal period not confirmed at an official source.
4. Allegheny's "annual" permit: calendar year or a year from issue?
5. Packet lines are judged as of today, not "still valid on the event day".
6. The engine cannot check that a health license's issuer matches the
   event's jurisdiction, or that an insurance certificate names the right
   organizer and limits. A reviewer must.
7. Workers' comp packet line has no "no-employees statement" alternative.
8. Pittsburgh's 2027 fire inspection only catches trucks first selling on or
   after Jan 1, 2027; existing trucks need it at renewal.
9. Single-event permits (Bethlehem 3-day, PDA temporary up to 14 days) are
   not modeled.

## Data the pack deliberately does not hold (house rule 5)

- W-9s (may carry a Social Security number): only the owner's statement and
  date are recorded.
- Driver's licenses and photo IDs asked for by towns: shown to the town,
  never stored.
