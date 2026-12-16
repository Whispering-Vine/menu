# Whispering Vine menus

`menu.json` is the Fourth Street menu source. `menu.pdf` is generated from that JSON using the same fixed React document, CSS, local fonts, and layout helper as the Fourth Street admin editor. Text uses five embedded TrueType faces; borders, icons, QR codes, and dot leaders are vectors. No remote website, older PDF, text masks, or network fonts participate in generation.

## Generate and verify

Requires Node 22.17+. Run `npm ci`, `npm run generate`, then `npm test`. On macOS the renderer uses installed Google Chrome. Set `CHROME_EXECUTABLE_PATH` to override; Linux uses the pinned packaged Chromium. `npm run generate -- --html` also writes a self-contained inspection page.

Pushes to `main`, manual runs, and the Sunday schedule generate and validate six letter pages, commit `menu.pdf`, then publish the exact validated JSON/PDF/assets to GitHub Pages at https://menu.wvwine.co. Overflow fails the build. Pull requests generate and validate without publishing. A generation failure cannot deploy a mismatched JSON/PDF pair. There is one publishing workflow; the old Webflow scraper and independent deploy jobs have been replaced.

## Toast publishing

After a successful website publish from `main`, the workflow syncs and publishes changed linked items for Fourth Street and South Creek. It uses the exact public menu revision. A linked item name or POS label that followed the previous menu name follows the new one. Toast keeps custom names and labels.

The weekly Toast jobs reconcile the live website menus. Use `dry_run` on either manual Toast workflow to preview changes. When Toast does not confirm publication, the job checks the changed names and prices on the live menu. A failed or still unconfirmed publish needs review in Toast before another attempt. The job never repeats the publish automatically.

## Editing and design

Edit menu content/flags/order in `menu.json` or save from the Fourth Street admin. The current storage categories and Toast metadata remain intact; food `print_section` determines print placement. `featured` controls the premium flight and cocktail; `featured_offer` identifies the burger-and-bottle offer with its own bottle/price rows. Legacy special-flight `hidden: true` means shown.

The shared source files under `src/` and `public/fourth-street-menu/` are synchronized from vine-admin using `scripts/sync-fourth-street-publisher.mjs` there. Change design in the admin source and sync it here to avoid editor/export drift. The PDF reference is v11.15, with the subsequent approved badge alignment and typography polish. Gluten-free markers use the original crossed-wheat SVG. Flight rows flow independently in each column, without blank lines added to match wrapping on the other side.

South Creek JSON, spirits data, and existing static menu assets retain their existing URLs. The main website reads this repository's published `menu.json` and links `menu.pdf`.
