# Card scanner (live camera website)

Point your phone's camera at a trading card. The page reads the card's name and printed number, looks the card up in free card databases, and shows its TCGplayer prices plus buttons for TCGplayer and graded eBay listings. You don't take a photo.

Everything runs in the browser. There's no server, no account and no API key.

## Put it online with GitHub Pages (about 5 minutes, free)

The camera only works on an `https://` address, so the page needs hosting. GitHub Pages works well for that.

1. Sign in at github.com, or make a free account.
2. Click **New** to make a repository. Name it `card-scanner`, set it to **Public**, and click **Create repository**.
3. Click **uploading an existing file**. Drag in every file from this folder (`index.html`, `app.js`, `lookup.js`, `parse.js`, `style.css`, `manifest.json` and the `icon-*.png` files), then click **Commit changes**.
4. Open **Settings → Pages**. Under **Branch**, choose `main` and `/ (root)`, then click **Save**.
5. Wait a minute, then open `https://YOUR-USERNAME.github.io/card-scanner/` in Safari on your iPhone. Allow the camera when Safari asks.
6. Optional: in Safari, tap **Share → Add to Home Screen** so it opens like an app.

To update the site later, upload the changed files to the same repository again.

## Using it

- Hold one card inside the frame, or lay it flat on a table and hold the phone over it. Once the picture is still for a moment, the page snaps a full-size picture on its own (the screen flashes) and reads that. It keeps snapping every few seconds until it finds the card, and the frame turns pink when it does.
- The gold button takes the picture straight away. The ⋯ button opens the game picker, a box to type a card name, and **Use a photo**, which reads a picture from your camera roll (the sharpest option). The left button pauses; tap the frame to scan again.
- The game picker starts on **Auto** every time. Auto works out each card's game from its own text (set codes like `OGN • 270/298` or `LOB-EN005`, and words like HP, Weakness, Instant, ATK/DEF, Lorcana's ink, One Piece's DON!!), so you can scan a Pokémon card and then a Riftbound card without changing anything. The result shows the game it picked. Pick a game yourself only if Auto keeps getting it wrong; that choice lasts until you reload the page.
- **Scan next card** goes on to the next card. **Not this card** shows other matches.
- Type a name in the search box if a card won't scan.

## What each game gets

| Game | Data source | TCGplayer prices | Card picture |
|---|---|---|---|
| Pokémon | TCGdex (free, no key) | Yes, market and low by version | Yes |
| Magic | Scryfall (free, no key) | Yes, normal and foil (daily) | Yes |
| Yu-Gi-Oh! | YGOPRODeck (free, no key) | Yes, for the printing it reads from the set code | No (YGOPRODeck asks apps not to load its images) |
| Lorcana | Lorcast (free, no key) | Yes, normal and foil | Yes |
| Riftbound | TCGplayer prices saved once a day by a GitHub Action from [TCGCSV](https://tcgcsv.com) (free, no key). Full card list built into the site (from [riftbound-cards](https://github.com/LouisCourrian/riftbound-cards), MIT), with Riftcodex for the TCGplayer listing | No free price source yet; the TCGplayer button opens the card's own listing | Yes |
| One Piece | OPTCG API (best effort) | Sometimes | Sometimes |
| Digimon and others | none | No, links only | No |

For every game, you get a TCGplayer button and eBay buttons for graded copies (All graded, PSA 10, PSA 9, BGS 9.5, CGC 10, TAG 10), with a **Sold listings** switch.

## Prices with Claude (no keys)

Each result has an **Ask Claude** link (under Listings and graded, or next to "No price yet"). It copies the card's name and opens your Claude "Card scanner" page, set as `claudePage` in `config.js`. Paste the name into that page's search box and Claude looks up TCGplayer and graded eBay prices, Riftbound included. You need to be signed in to Claude. Leave `claudePage` empty to hide the link.

## Price helper (Riftbound prices and graded eBay prices)

Riftbound prices and graded eBay prices need keys, and keys can't sit in a public website. `worker.js` is a small free Cloudflare Worker that keeps them secret and answers the site.

1. **TCG API key:** sign up at tcgapi-site.pages.dev (free, 100 lookups a day) and create an API key. It's shown only once, so copy it somewhere safe.
2. **eBay keys:** sign up at developer.ebay.com. Under Application Keysets, create a **Production** keyset. If eBay asks about marketplace account deletion notices, choose the option that you don't keep eBay user data. Copy the **App ID (Client ID)** and the **Cert ID (Client Secret)**.
3. **Cloudflare:** sign up at dash.cloudflare.com (free). Open **Workers & Pages**, tap **Create**, pick **Worker** and the Hello World start, name it `card-scanner-prices`, then **Deploy**.
4. Tap **Edit code**, delete what's there, paste everything from `worker.js` in this repository, and tap **Deploy**.
5. In the worker's **Settings → Variables and Secrets**, add three **Secret** values: `TCGAPI_KEY`, `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET`, then deploy.
6. Open the worker's address (it ends in `.workers.dev`). It should say `"ok":true,"tcgapi":true,"ebay":true`.
7. Put that address in `config.js` as `priceHelper`.

If your site lives somewhere other than iky0.github.io, also add a plain variable `ALLOWED_ORIGIN` with your site's address.

## Limits

- Graded prices show only once the price helper is set up, and they're current asking prices. eBay only gives sold prices to partners it approves.
- TCGplayer no longer gives new developers API keys, so prices come from the free databases above. They update daily or less often.
- The text reader (Tesseract) downloads about 10 MB the first time and is slower on older phones. Glare, sleeves and foil can stop it reading a card.
- Non-English cards often won't match.

## Files

- `index.html`: the page.
- `style.css`: the look.
- `config.js`: the price helper's address and your Claude page.
- `worker.js`: the price helper, which runs on Cloudflare, not on GitHub.
- `app.js`: camera, scan loop, results and history.
- `parse.js`: pulls the name and codes out of the text it reads.
- `lookup.js`: calls the card databases and builds the TCGplayer and eBay links.
- `riftbound-data.js`: every Riftbound card's name, number and picture, so Riftbound cards match on the phone.
- `riftbound-local.js`: finds the Riftbound card whose name and number best fit what the reader saw.
- `riftbound-art.json`: a tiny colour grid of every Riftbound card with more than one printing, saved by `.github/workflows/riftbound-art.yml` (`tools/riftbound_art.py`). When the small number can't be read, the scanner compares the snapped card's colours with these to pick the regular, alternate-art or overnumbered printing. A star after the number ("228*/219") picks the signed printing.
- `pokemon-data.js`: every English Pokémon card's name, set and number, from PokemonTCG/pokemon-tcg-data.
- `card-names.js`: checks what the reader saw against each game's full list of card names, and for Pokémon against the number and set size too.
- `names/`: name and code lists for Yu-Gi-Oh!, Lorcana, One Piece and Digimon, saved weekly by `.github/workflows/card-names.yml`. Magic's list comes from Scryfall.

## How a scan is read

1. A sharp still of the card is read whole, and its text tells which game it is.
2. The strip with the card's name and the strip with its number or code are cut out, enlarged and cleaned up (black and white that copes with glare and shadow) and read again.
3. What was read is checked against that game's full card list on the phone, so a misread letter or two still finds the real card. For Pokémon, the number and set size (like 094/146) pick the exact printing, and settle Pikachu against Pikachu ex.
4. The card databases are then asked for that exact card, its picture and its prices.

When the reader can't tell two cards apart, it says so and lists both instead of guessing.

## Updating the Pokémon list

When a new Pokémon set comes out, get a fresh copy of github.com/PokemonTCG/pokemon-tcg-data and run `python3 tools/build_pokemon_data.py path/to/pokemon-tcg-data pokemon-data.js`, or ask Claude to do it.

## Updating the Riftbound list

When a new Riftbound set comes out, download `cards.json` from the latest riftbound-cards release and run `python3 tools/build_riftbound_data.py cards.json riftbound-data.js`, or ask Claude to do it.

## My cards list

Every card you scan goes into **My cards** with a count. Scan the same card again, or tap **+**, to add one; tap **−** to take one off. Each line shows the price for one card times how many you have, and the total is at the bottom. If a scan picked the wrong card, tap **Not this card** and choose the right one, and the count moves over. The list stays on your phone (in the browser), so each friend has their own.

## Riftbound prices

`.github/workflows/riftbound-prices.yml` runs `tools/update_riftbound_prices.mjs` a few times a day. It downloads Riftbound prices from TCGCSV, which copies TCGplayer's prices once a day, and saves them in `riftbound-prices.json`. The site reads that file, so it needs no key and never calls TCGCSV from your phone. You can run it by hand from the repo's **Actions** tab.

Graded prices from eBay still need an eBay key, so the eBay buttons open searches instead.

## Update pop-up

Open copies of the site check `version.json` when they open, when you come back to them, and every 5 minutes. When it differs from the version the page was built with, an **Update ready** banner offers **Refresh**, which fetches every file again past the browser's cache and reloads. My cards and recent scans are kept in the phone's storage, so they survive it.

After changing the site's code, run `python3 tools/bump_version.py` before pushing. It stamps a new version into `version.json` and `update.js`. Price and name-list updates from the Actions don't change the version, so they don't show the banner.
