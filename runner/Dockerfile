# TestBalloon runner: one image for QA, accessibility, Lighthouse and the basic check.
# Claims jobs from the dashboard's internal API, runs each module in a child process, uploads results to the
# ingest with the per-run write token. Needs no database, no keys, no Docker socket.
# Run it with cap_drop ALL and no-new-privileges, as root only with the rights entrypoint.sh needs for the network filter (selfhost/compose.yml).
#
# PLAYWRIGHT_REF: Playwright base image, pinned "tag@sha256:…".
ARG PLAYWRIGHT_REF=v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199

# The full Chromium is only for visible windows; the runner uses the headless shell. The copy into an empty image is what
# saves the space (about 200 MB compressed), a delete in a later layer would not.
FROM mcr.microsoft.com/playwright:${PLAYWRIGHT_REF} AS base
RUN rm -rf /ms-playwright/chromium-* /usr/local/include/node && ls -d /ms-playwright/chromium_headless_shell-*
# Node may be started but not read: then the kernel keeps the memory of the runner closed for the test processes of the same user.
RUN chmod 0711 "$(readlink -f "$(command -v node)")"

FROM scratch
COPY --from=base / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 LC_ALL=C.UTF-8 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
LABEL org.opencontainers.image.source="https://github.com/haubergmbh/testballoon" \
      org.opencontainers.image.title="testballoon-runner" \
      org.opencontainers.image.description="Test runner (QA, accessibility, Lighthouse, basic check)" \
      org.opencontainers.image.licenses="Apache-2.0"

# tini as PID 1 reaps the zombies of killed browsers; the entrypoint starts it without RUNNER_TOKEN in its
# environment (so do not use Docker's own `init: true`, which would keep the token in PID 1).
RUN apt-get update && apt-get install -y --no-install-recommends tini nftables && rm -rf /var/lib/apt/lists/*

WORKDIR /runner
COPY runner/package.json runner/package-lock.json ./
# Optional build secret "ca": an extra CA for builds behind a TLS-inspecting proxy; not used in CI.
RUN --mount=type=secret,id=ca,required=false \
    NODE_EXTRA_CA_CERTS=$([ -f /run/secrets/ca ] && echo /run/secrets/ca) \
    npm ci --omit=dev --no-audit --no-fund --ignore-scripts && npm cache clean --force && chmod -R a-w node_modules
COPY LICENSE NOTICE ./
COPY runner/entrypoint.sh ./
COPY runner/src ./src
COPY runner/modules ./modules
COPY runner/lib ./lib
COPY runner/suites ./suites
# node_modules is already read-only; touching it here again would store it twice.
RUN chmod 0555 entrypoint.sh && chown -R root:root entrypoint.sh src modules lib suites && \
    chmod -R a-w entrypoint.sh src modules lib suites && chmod a-w /runner

# pwuser (uid 1000) comes with the Playwright base image.
USER pwuser
ENV NODE_ENV=production
# Release tag for the status page (last, so it never invalidates the cached layers).
ARG SERVICE_VERSION=dev
ENV SERVICE_VERSION=$SERVICE_VERSION
ENTRYPOINT ["/runner/entrypoint.sh"]
