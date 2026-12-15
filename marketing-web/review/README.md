# Riders marketing website review

Review the [local development site](http://127.0.0.1:4321/). The screenshots below show the production build, where rider registration is closed. The local development rider page retains its simulation.

## Before and after

| Area | Original | Updated |
| --- | --- | --- |
| First screen | Plain mint rectangle and recruitment as the secondary action | Existing rider and logo, illustrated city backdrop, booking and How it works actions, three benefits |
| Delivery services | Three basic delivery categories | Six illustrated use cases, with Parcel, Document and Food retained as the actual app selections |
| Booking | Three homepage stages and a separate seven-step guide | Five shared steps covering details, offers, rider choice, live tracking and direct payment |
| Customer app | No dedicated introduction | Two-column feature showcase that stacks on mobile |
| Business | Brief generic service description | Dedicated section and six examples on the Business page, including florists and gift shops |
| Coverage and recruitment | Recruitment banner above coverage | Route availability guidance and questions first, then a smaller recruitment invitation |
| Navigation | Booking could appear twice with the menu open | One visible booking action in the open mobile menu, Escape returns focus, grouped footer links |
| Search and sharing | Titles, descriptions and canonical links | Open Graph metadata, canonical checks, sitemap and review-stage indexing restrictions |

## Full-page screenshots

| Page | Desktop | Mobile |
| --- | --- | --- |
| Original homepage | [1440 px](before-home-1440.png) | [390 px](before-home-390.png) |
| home | [1440 px](after-home-1440.png) | [390 px](after-home-390.png) |
| how it works | [1440 px](after-how-it-works-1440.png) | [390 px](after-how-it-works-390.png) |
| business | [1440 px](after-business-1440.png) | [390 px](after-business-390.png) |
| about | [1440 px](after-about-1440.png) | [390 px](after-about-390.png) |
| help | [1440 px](after-help-1440.png) | [390 px](after-help-390.png) |
| become a rider | [1440 px](after-become-a-rider-1440.png) | [390 px](after-become-a-rider-390.png) |
| privacy | [1440 px](after-privacy-1440.png) | [390 px](after-privacy-390.png) |
| terms | [1440 px](after-terms-1440.png) | [390 px](after-terms-390.png) |

## Verification

- Astro built eight HTML pages and the sitemap. Astro check reported zero errors, warnings or hints across 25 files.
- All six existing registration tests passed against fresh production output. The tests cover the production exclusion, session resets, shared refresh, logout and blocked live requests.
- Local Chrome checks covered all eight pages at 320, 390, 768, 1024, 1440 and 1920 CSS pixels, plus 769 and 950 around the navigation breakpoints. No horizontal overflow, failed image decodes or browser console errors were detected. Screenshot review caught and resolved a stacked desktop header.
- Checked the mobile menu toggle, expanded state, single visible booking action and Escape dismissal. Visible focus styles, reduced-motion rules and a skip link are in place.
- Checked 170 anchor occurrences across the production HTML. Local routes returned HTTP 200 and fragments resolved. All 22 Book a delivery links target https://app.riders.co.zw exactly. External booking was checked by URL only. No live order was placed.
- Verified that the development homepage and rider page load, with the simulation present only on the latter. Production excludes the form, preview numbers and simulation code. No changes were made to the registration modules.
- Browser checks used desktop Chrome with viewport emulation. Physical phones, Safari, Firefox and screen-reader testing remain unverified.

## Performance and file inventory

The original 743 × 718 PNG remains available. The WebP served on the homepage, About and rider pages is 118,386 bytes versus 797,886 bytes for the PNG. That saves 679,500 bytes per uncached load, about 85%. The main image has high fetch priority. The homepage business illustration loads lazily. Image dimensions reserve space during loading. No new dependencies, remote fonts or third-party scripts were added.

**Created**

- `src/components/Icon.astro`, `Services.astro`, `Steps.astro`
- `public/images/city.svg`, `public/images/rider.webp`
- `src/pages/sitemap.xml.ts`, `public/robots.txt`
- `review/README.md` and 18 PNG screenshots. Review material is outside the public directory.

**Updated**

- `src/pages/` — index, how-it-works, business, about, help, become-a-rider, privacy and terms Astro pages
- `src/components/Header.astro`, `src/components/Footer.astro`, `src/layouts/Base.astro`
- `src/styles/global.css` and `public/menu.js`

Build output and temporary local verification files are under ignored `dist/` and `.astro/` directories.

## Remaining inputs and publication decisions

- No approved customer app screenshots were available in the marketing project. Supply portrait captures of booking details, rider offers and selection, live tracking, and delivered status. Remove private names, addresses, phone numbers and exact locations before publication.
- Coverage stays route-based until cities are confirmed. Terms and privacy remain explicitly unpublished and excluded from the sitemap. No contact details or service guarantees were invented.
- All builds currently include noindex and nofollow, and robots.txt disallows crawling. Before public launch, allow indexing only for the approved production site and advertise the sitemap there. Canonical and Open Graph URLs use the existing https://www.riders.co.zw site setting.

## Repository state

Git status from the marketing directory matched the initial status. The entire marketing directory was already untracked, so the file inventory above reflects this editing session.

```text
 M ../android-rider/app/build.gradle.kts
 M ../android-rider/build.gradle.kts
?? ./
```

All project edits stayed inside marketing-web. Both pre-existing Android changes were left untouched. No staging, commit, push, deployment, environment, DNS or Vercel changes were made.
