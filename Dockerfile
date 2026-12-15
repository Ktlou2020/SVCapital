# ── Stage 1: Build ──────────────────────────────────
FROM node:20-alpine AS build

WORKDIR /app/server

# Install server dependencies
COPY server/package*.json ./
RUN npm install --production --no-audit --no-fund

# ── Stage 2: Production ──────────────────────────────
FROM node:20-alpine AS production

# Set NODE_ENV so SSL is enabled and production optimisations apply
ENV NODE_ENV=production

# Set working directory to /app (project root)
WORKDIR /app

# Copy frontend static files
COPY assets/    ./assets/
COPY css/       ./css/
COPY js/        ./js/
COPY portal/    ./portal/
COPY admin/     ./admin/
COPY ifa/       ./ifa/
COPY fund/      ./fund/
COPY team/      ./team/
# Every page here must also be in package.json's pages:build list, and the
# other way round: the two are the Railway image and the Cloudflare build,
# and a page in one and not the other is live on one host and a 404 on the
# other. institutional.html and private-clients.html were written, linked
# from the menu, reviewed and published to Cloudflare while this list went
# unchanged — so on Railway the links were in the navigation and both pages
# answered "Not found". check-deployed-pages.cjs compares the two lists.
COPY index.html           ./
COPY login.html           ./
COPY signup.html          ./
COPY get-app.html         ./
COPY institutional.html   ./
COPY private-clients.html ./
COPY groups.html          ./
COPY group-constitution-template.html      ./
COPY group-investment-policy-template.html ./
COPY group-notice-fund.html ./
COPY terms.html      ./
COPY popia.html      ./
COPY paia.html       ./
COPY complaints.html ./
COPY fraud-alerts.html ./
COPY robots.txt      ./
COPY sitemap.xml     ./

# What Android fetches to decide whether the app may open this host's links.
# server/index.js has had a route for it since November and that route
# answered 404 on production the whole time, to Google's verifier included:
# the route reads a file, and nothing here copied the file into the image.
# check-assetlinks.cjs now holds every file the server serves by name
# against this list.
COPY .well-known/ ./.well-known/

# Copy server (with node_modules from build stage)
COPY server/    ./server/
COPY --from=build /app/server/node_modules ./server/node_modules

# Create non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser  -S nodejs -u 1001
USER nodejs

# Railway injects PORT at runtime (typically 8080).
# EXPOSE is documentation only — use the $PORT env var.
# Do NOT add a Docker HEALTHCHECK here: Railway uses healthcheckPath
# from railway.toml and knows the correct port. A hardcoded Docker
# HEALTHCHECK against port 3000 would fail and kill the container.
EXPOSE 8080

CMD ["node", "server/index.js"]
