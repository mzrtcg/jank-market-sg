-- price_cards: every word of the search must match the card name, set name or number (rarity words like "sir"/"sar" are ignored), so
-- "raikou sir delta reign" finds Raikou ex from Delta Reign. Applied as migration price_cards_word_search; the full function lives in the database.

-- Follow-up (migration price_cards_prefer_full_set_name): when listings of one card mix a set code and a set name (DLR vs Delta Reign),
-- the card now shows the longest label (the full name) instead of the alphabetically larger one, so name searches find it. Also renamed set_name 'DLR' to 'Delta Reign' on listings.

-- Follow-up (migration price_cards_match_set_codes): a set's codes (learned from listings that carry both set_code and set_name, e.g. DLR = Delta Reign, M6 = Storm Emeralda)
-- also count as words for that set, so "raikou dlr" finds Raikou ex from Delta Reign.
