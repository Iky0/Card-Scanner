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
- **Snap now** takes the picture straight away. **Use a photo** reads a picture from your camera roll or the camera app, which is the sharpest option.
- Pick the game at the top if you know it. **Any game** checks Pokémon, Magic, Yu-Gi-Oh!, Lorcana and Riftbound. Pick **Lorcana**, **One Piece** or **Riftbound** for those cards, because their names sit in a different spot.
- **Scan next card** goes on to the next card. **Not this card** shows other matches.
- Type a name in the search box if a card won't scan.

## What each game gets

| Game | Data source | TCGplayer prices | Card picture |
|---|---|---|---|
| Pokémon | TCGdex (free, no key) | Yes, market and low by version | Yes |
| Magic | Scryfall (free, no key) | Yes, normal and foil (daily) | Yes |
| Yu-Gi-Oh! | YGOPRODeck (free, no key) | Yes, for the printing it reads from the set code | No (YGOPRODeck asks apps not to load its images) |
| Lorcana | Lorcast (free, no key) | Yes, normal and foil | Yes |
| Riftbound | Riftcodex (free, no key) | No free price source yet; the TCGplayer button opens the card's own listing | Yes |
| One Piece | OPTCG API (best effort) | Sometimes | Sometimes |
| Digimon and others | none | No, links only | No |

For every game, you get a TCGplayer button and eBay buttons for graded copies (All graded, PSA 10, PSA 9, BGS 9.5, CGC 10, TAG 10), with a **Sold listings** switch.

## Limits

- Graded prices aren't shown in the app. No free database gives eBay graded sales to a web page, so the eBay buttons open the live listings instead.
- TCGplayer no longer gives new developers API keys, so prices come from the free databases above. They update daily or less often.
- The text reader (Tesseract) downloads about 10 MB the first time and is slower on older phones. Glare, sleeves and foil can stop it reading a card.
- Non-English cards often won't match.

## Files

- `index.html`: the page.
- `style.css`: the look.
- `app.js`: camera, scan loop, results and history.
- `parse.js`: pulls the name and codes out of the text it reads.
- `lookup.js`: calls the card databases and builds the TCGplayer and eBay links.
