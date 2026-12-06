# Third-Party Notices and License Attribution

IntentOS is built on top of open-source software and integrates with the Spree Commerce platform. IntentOS does **not** claim ownership of upstream Spree Commerce code, packages, assets, or third-party libraries.

Where a dependency is inherited through `@spree/dashboard` / `@spree/dashboard-ui` rather than declared directly in IntentOS source manifests, its inclusion is noted below.

---

## 1. Upstream Commerce Platform (Spree Commerce)

| Component | Version | License | Source URL | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Host Rails server scaffold (`server/`, [`server/LICENSE.md`](./server/LICENSE.md)) | Rails `8.1.4.1` | MIT (`Copyright (c) 2026 Vendo Connect Inc., Vendo Sp. z o.o.`) | https://github.com/spree/spree | Host commerce API server scaffold |
| Spree Commerce Ruby gems (`spree`, `spree_core`, `spree_api`, `spree_dashboard`, `spree_emails`, `spree_stripe`, `spree_paypal_checkout`, `spree_adyen`, `spree_avalara`, `spree_easypost`, `spree_meilisearch`, `spree_opentelemetry`, `spree_mcp`) | `6.0.7` (`server/Gemfile.lock`) | BSD-3-Clause (upstream Spree Commerce) | https://github.com/spree/spree | Commerce engine & Admin API v3 gems |
| `@spree/admin-sdk` | `6.0.7` | MIT | https://github.com/spree/spree.git | Direct (`apps/dashboard`) |
| `@spree/dashboard` | `6.0.7` | MIT | https://github.com/spree/spree.git | Direct (`apps/dashboard`) |
| `@spree/dashboard-core` | `6.0.7` | MIT | https://github.com/spree/spree.git | Direct (`apps/dashboard`) |
| `@spree/dashboard-ui` | `6.0.7` | MIT | https://github.com/spree/spree.git | Direct (`apps/dashboard`) |
| `@spree/core` | `6.0.7` | MIT | https://github.com/spree/spree.git | Inherited (`@spree/dashboard-ui` / `@spree/dashboard`) |
| `@spree/cli` | `3.8.2` | MIT | https://github.com/spree/spree.git | Direct (root `package.json`) |
| `@spree/docs` | `6.0.7` | CC-BY-4.0 | https://github.com/spree/spree.git | Direct (root `package.json`) |

### Spree Commerce BSD-3-Clause & Host Scaffold MIT Attribution

- The host Rails application scaffold in `server/` includes [`server/LICENSE.md`](./server/LICENSE.md) under the **MIT License** (`Copyright (c) 2026 Vendo Connect Inc., Vendo Sp. z o.o.`).
- The underlying **Spree Commerce** platform gems (`spree 6.0.7` and companion `spree_* 6.0.7` gems in `server/Gemfile.lock`) are upstream open-source software licensed under the **BSD 3-Clause License** (Copyright © Spree Commerce / Vendo Connect Inc. and contributors).
- Upstream `@spree/*` npm packages bundled in `apps/dashboard` declare the **MIT** license in their package manifests (`node_modules/@spree/*/package.json`), and `@spree/docs` declares **CC-BY-4.0**.

---

## 2. IntentOS Backend Dependencies (`intentos-backend`)

### Runtime Dependencies

| Package | Version | License | Source URL | Usage |
| :--- | :--- | :--- | :--- | :--- |
| `dotenv` | `16.6.1` | BSD-2-Clause | https://github.com/motdotla/dotenv | Direct (`intentos-backend`) |
| `express` | `4.22.3` | MIT | https://github.com/expressjs/express | Direct (`intentos-backend`) |
| `zod` | `3.25.76` | MIT | https://github.com/colinhacks/zod | Direct (`intentos-backend`) |

### Development & Testing Dependencies

| Package | Version | License | Source URL | Usage |
| :--- | :--- | :--- | :--- | :--- |
| `@types/express` | `4.17.25` | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped | Direct (`intentos-backend`) |
| `@types/node` | `22.20.7` | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped | Direct (`intentos-backend`) |
| `@types/supertest` | `6.0.3` | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped | Direct (`intentos-backend`) |
| `supertest` | `7.3.2` | MIT | https://github.com/ladjs/supertest | Direct (`intentos-backend`) |
| `tsx` | `4.23.15` | MIT | https://github.com/privatenumber/tsx | Direct (`intentos-backend`) |
| `typescript` | `5.9.3` | Apache-2.0 | https://github.com/microsoft/TypeScript | Direct (`intentos-backend`) |
| `vitest` | `3.2.7` | MIT | https://github.com/vitest-dev/vitest | Direct (`intentos-backend`) |

---

## 3. Dashboard Application Dependencies (`apps/dashboard`)

### Direct Runtime Dependencies

| Package | Version | License | Source URL | Usage |
| :--- | :--- | :--- | :--- | :--- |
| `@tanstack/react-query` | `5.108.4` | MIT | https://github.com/TanStack/query | Direct (`apps/dashboard`) |
| `@tanstack/react-router` | `1.170.46` | MIT | https://github.com/TanStack/router | Direct (`apps/dashboard`) |
| `i18next` | `27.2.10` | MIT | https://github.com/i18next/i18next | Direct (`apps/dashboard`) |
| `react` | `19.3.1` | MIT | https://github.com/facebook/react | Direct (`apps/dashboard`) |
| `react-dom` | `19.3.1` | MIT | https://github.com/facebook/react | Direct (`apps/dashboard`) |
| `react-hook-form` | `7.92.0` | MIT | https://github.com/react-hook-form/react-hook-form | Direct (`apps/dashboard`) |
| `react-i18next` | `18.0.3` | MIT | https://github.com/i18next/react-i18next | Direct (`apps/dashboard`) |

### Direct Development & Testing Dependencies

| Package | Version | License | Source URL | Usage |
| :--- | :--- | :--- | :--- | :--- |
| `@biomejs/biome` | `2.6.9` | MIT OR Apache-2.0 | https://github.com/biomejs/biome | Direct (`apps/dashboard`) |
| `@playwright/test` | `1.65.2` | Apache-2.0 | https://github.com/microsoft/playwright | Direct (`apps/dashboard`) |
| `@types/react` | `19.3.3` | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped | Direct (`apps/dashboard`) |
| `@types/react-dom` | `19.3.0` | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped | Direct (`apps/dashboard`) |
| `@vitejs/plugin-react` | `6.3.1` | MIT | https://github.com/vitejs/vite-plugin-react | Direct (`apps/dashboard`) |
| `patch-package` | `8.0.1` | MIT | https://github.com/ds300/patch-package | Direct (`apps/dashboard`) |
| `typescript` | `7.0.2` | Apache-2.0 | https://github.com/microsoft/TypeScript | Direct (`apps/dashboard`) |
| `vite` | `8.4.1` | MIT | https://github.com/vitejs/vite | Direct (`apps/dashboard`) |
| `vitest` | `5.1.2` | MIT | https://github.com/vitest-dev/vitest | Direct (`apps/dashboard`) |

---

## 4. Inherited UI Libraries, Icons, and Bundled Fonts

These packages are inherited through `@spree/dashboard` and `@spree/dashboard-ui` and bundled into the dashboard build (`apps/dashboard/dist/`):

| Package | Version | License | Source URL | Category |
| :--- | :--- | :--- | :--- | :--- |
| `@fontsource-variable/geist` | `5.3.0` | OFL-1.1 | https://github.com/fontsource/font-files | Font |
| `@fontsource-variable/geist-mono` | `5.3.0` | OFL-1.1 | https://github.com/fontsource/font-files | Font |
| `@fontsource-variable/inter` | `5.3.0` | OFL-1.1 | https://github.com/fontsource/font-files | Font |
| `lucide-react` | `1.74.0` | ISC | https://github.com/lucide-icons/lucide | Icons |
| `flag-icons` | `7.6.0` | MIT | https://github.com/lipis/flag-icons | Country flag SVGs |
| `recharts` | `3.10.1` | MIT | https://github.com/recharts/recharts | Charts |
| `@base-ui/react` | `1.8.0` | MIT | https://github.com/mui/base-ui | UI primitives |
| `tailwindcss` | `4.3.5` | MIT | https://github.com/tailwindlabs/tailwindcss | CSS framework |
| `date-fns` | `4.4.0` | MIT | https://github.com/date-fns/date-fns | Date utilities |
| `date-fns-tz` | `3.2.0` | MIT | https://github.com/marnusw/date-fns-tz | Timezone utilities |

---

## 5. Direct Ruby Gems in `server/Gemfile` / `server/Gemfile.lock`

In addition to `rails` (`8.1.4.1`) and `spree*` (`6.0.7`), `server/Gemfile` declares direct runtime/dev gems locked in `server/Gemfile.lock`, including:
`aws-sdk-s3` (`1.238.0`), `bootsnap` (`1.26.1`), `cloudflare-rails` (`7.0.0`), `image_processing` (`1.14.0`), `lograge` (`0.15.1`), `mission_control-jobs` (`1.3.1`), `pg` (`1.7.0`), `puma` (`8.1.2`), `rack-cors` (`3.0.0`), `sentry-rails` (`7.2.0`), `sentry-ruby` (`7.2.0`), `solid_cable` (`4.1.0`), `solid_cache` (`1.0.10`), `solid_queue` (`1.7.2`), and `thruster` (`0.1.27`).

## 6. Verification Scope & Unresolved Items

- **JavaScript/TypeScript packages**: Direct and key inherited UI/font package versions and licenses in Sections 2–4 were verified directly from installed `node_modules/*/package.json` manifests. Transitive npm packages beyond those listed were not individually enumerated.
- **RubyGems (`server/Gemfile.lock`)**: Gem versions were verified from `server/Gemfile.lock`, and `server/LICENSE.md` (MIT) was verified on disk. However, Ruby gems are installed inside the Docker `bundle_cache` volume rather than on the host filesystem, so individual `.gemspec` license fields for direct and transitive Ruby gems in `server/Gemfile.lock` were **not** inspected and remain unresolved pending a `bundle exec` license check inside the container.
