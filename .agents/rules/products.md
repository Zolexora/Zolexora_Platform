# Zolexora Platform — Product Descriptions

Always use these canonical names, descriptions and paths. FleetCores is the canonical name for the former TMS product; never introduce `TMS` or `Zolexora_TMS` in new user-facing names. Never use the old folder names (`ZolexoraMarketplace`, `TheTextileCare`, `apps/platform-core/...`): every product lives at `Applications/<Product>/`.

## Product Reference Table

| Product | Description | Path |
| --- | --- | --- |
| Zolexora Shop | Ecom marketplace app | `Applications/ShopCraft/` |
| The Textile Care | Laundry app | `Applications/CleanWave/` |
| Zolexora Fleetcores | Transport management | `Applications/FleetCores/` |
| Zolexora IMS | Inventory management | `Applications/POSLedger/` |
| Zolexora ERP | ERP on Frappe/ERPNext | `Applications/ERPengine/` |
| Zolexora IronClub | Gym management | `Applications/CoreOrbit/` |
| Rento Easy | Property rental | `Applications/RentoEasy/` |
| Zolexora AppSuite | Commissioned-app intake + dev console | `Applications/LaunchPad/` |
| Zolexora AI | Multi-agent codebase generator | `Applications/Shreemati/` |
| Zolexora Engage | WhatsApp driver dispatch | `Applications/Engagehub/` |
| ClarityFi | Personal finance tracker | `Applications/MoneyCore/` |
| Maun Kavach | Encrypted messenger | `Applications/Maunguard/` |

## Zolexora Shop — Ecom Marketplace App

**What it is:** Multi-storefront e-commerce marketplace.

- Two branded storefronts: **Zolexora Shop** (`shop.zolexora.com`) and **Mahila Madel** (`mahilamadel.store`) — `apps/web/{shop,mahila-madel}`, `apps/mobile/{shop,mahila-madel}`
- Shared **seller portal** (`seller.zolexora.com`) and **marketplace admin** (`admin.marketplace.zolexora.com`) — `apps/web/zolexora-seller`, `apps/mobile/zolexora-seller`, `apps/admin`
- Backend: FastAPI (Python 3.12) · PostgreSQL · Redis — `services/marketplace-api/`
- Frontend: Next.js (web) + Expo React Native (mobile)
- Product-local packages: `packages/shared-api`, `packages/shared-config`
- Path: `Applications/ShopCraft/`

## The Textile Care — Laundry App

**What it is:** Multi-tenant, white-label laundry services platform.

- Customer: `apps/marketplace-web` + `apps/marketplace-mobile`
- Laundry shop owners: `apps/seller-web` + `apps/seller-mobile`
- Delivery: `apps/driver-mobile` (pickup & delivery)
- Platform admin: `apps/admin-web`
- Backend: FastAPI (Python 3.12) · PostgreSQL · Redis — `services/backend/`
- Frontend: Next.js (web) + Expo React Native (mobile)
- Key domains: orders, pickups, driver assignment, pricing, billing, settlement, memberships, multi-tenant RBAC
- Path: `Applications/CleanWave/`
