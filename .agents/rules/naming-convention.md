# Naming Convention (User-Named Files & Folders Only)

When an AI agent creates or renames **user-named** files, folders, apps, or packages (where the platform/developer chooses the name):

1. **Keep names short (8–12 letters)**:
   - Aim for **8 to 12 alphabetic characters** (excluding extensions and optional `-`/scope prefixes), e.g., `FleetCores`, `AuthGuard`, `Authservice`, `Myaccount`, `Admincore`, `WorkSpace`, `CmdHelper`, `SystemOps`, `TestRunner`.
   - Prefer concise, descriptive names (`fleet-webapp`, `fleet-admin`, `yatraago-user`) over long multi-word names (`zolexora-platform-admin-web-portal`).
2. **FleetCores naming**: Use `FleetCores` in product-facing names, paths, scripts, workflows, and documentation. Do not introduce the retired `TMS`/`Zolexora-tms` branding. Existing wire-level auth slugs, database keys, native app identifiers, and cloud resource IDs are compatibility contracts and must be migrated separately rather than changed by text replacement.
3. **Scope — User-Named Only**:
   - This rule applies **only** where you or the user are free to choose the name.
   - **Never rename** tooling-, framework-, or platform-required filenames such as `.infisical.json`, `compose.yaml`, `Dockerfile`, `package.json`, `tsconfig.json`, `AGENTS.md`, `README.md`, `nginx.conf`, or `.gitignore`.
