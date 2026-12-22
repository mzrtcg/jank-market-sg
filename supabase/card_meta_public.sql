-- Artist pages (/artist/<name>/) are built at deploy by scripts/section-pages.mjs with the public (anon) key.
-- card_meta holds public card facts only (name, set, number, rarity, illustrator, dex), so anyone may read it.
-- Without this policy the build skips the artist pages and everything else still deploys.
drop policy if exists "card facts are public" on public.card_meta;
create policy "card facts are public" on public.card_meta for select to anon, authenticated using (true);
