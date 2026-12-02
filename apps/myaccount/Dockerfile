# Multi-stage production build for @zolexora/myaccount
# Build context MUST be repo root: docker build -f apps/myaccount/Dockerfile .
FROM node:24-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.12.3 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.json ./
COPY packages ./packages
COPY apps/myaccount ./apps/myaccount

RUN pnpm install --frozen-lockfile --ignore-scripts --filter @zolexora/myaccount...
RUN pnpm --filter @zolexora/utils build \
 && pnpm --filter @zolexora/auth-client build \
 && pnpm --filter @zolexora/myaccount build

FROM nginx:alpine AS runner
RUN rm -rf /etc/nginx/conf.d/*
COPY apps/myaccount/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/myaccount/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=20s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:80/healthz || exit 1
CMD ["nginx", "-g", "daemon off;"]
