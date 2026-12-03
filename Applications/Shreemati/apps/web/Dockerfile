# Frontend Dockerfile for Swarm Factory
# Build context: repo root. Multi-stage build: build with Node, serve static files with nginx

# Build stage
FROM node:22-alpine AS builder
WORKDIR /repo
RUN corepack enable

# Install dependencies via pnpm workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY Applications/Shreemati/apps/web/package.json ./Applications/Shreemati/apps/web/package.json
RUN pnpm install --frozen-lockfile --ignore-scripts --filter ./Applications/Shreemati/apps/web

# Copy sources and build
COPY Applications/Shreemati/apps/web/ ./Applications/Shreemati/apps/web/
ARG VITE_API_KEY=swarm-factory-dev-key
ARG VITE_API_BASE_URL=
ARG VITE_API_URL=
ARG VITE_WS_BASE_URL=
ARG VITE_WS_URL=
ENV VITE_API_KEY=$VITE_API_KEY
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_WS_BASE_URL=$VITE_WS_BASE_URL
ENV VITE_WS_URL=$VITE_WS_URL
RUN pnpm --dir Applications/Shreemati/apps/web build

# Production stage
FROM nginx:stable-alpine AS production

# Remove default nginx content and copy built files
RUN rm -rf /usr/share/nginx/html/*
COPY --from=builder /repo/Applications/Shreemati/apps/web/dist/ /usr/share/nginx/html/

# Copy nginx template to enable envsubst of VITE_API_KEY into conf
COPY Applications/Shreemati/apps/web/nginx/default.conf.template /etc/nginx/templates/default.conf.template

# Expose port 80 and run nginx
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
