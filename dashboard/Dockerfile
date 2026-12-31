# Dashboard: the React app is built in a Node stage, server.py serves it together with the API.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /build
# Build context = repo root (shared db/ migrations).
COPY dashboard/frontend/package.json dashboard/frontend/package-lock.json ./
RUN npm ci
# Playwright trace viewer. Before the app source, so the large download stays cached. The same version as in the runner:
# an older viewer cannot open newer traces. Copied into dist/ after the build, which empties dist/.
RUN npm i --no-save playwright-core@1.66.1
# Version for the footer. After the downloads above, so a new version does not fetch them again.
ARG DASHBOARD_VERSION=dev
ENV VITE_DASHBOARD_VERSION=$DASHBOARD_VERSION
COPY dashboard/frontend/ ./
COPY locales /locales
# Build the React app, bake the viewer bundle in, and rebrand it to "TestBalloon QA" (Apache-2.0 permits
# this; attribution kept in brand/NOTICE + the trace-modal footer). Overlay approach — swap the logo/favicon
# asset + <title> + inject brand/tb-brand.js which rewrites the visible "Playwright" wordmark/landing strings.
RUN npm run build \
    && cp -r node_modules/playwright-core/lib/vite/traceViewer /build/dist/traceviewer \
    && cp /build/brand/tb-logo.svg /build/dist/traceviewer/playwright-logo.svg \
    && cp /build/brand/tb-brand.js /build/dist/traceviewer/tb-brand.js \
    && cp /build/brand/NOTICE /build/dist/traceviewer/NOTICE.playwright \
    && cp node_modules/playwright-core/LICENSE node_modules/playwright-core/ThirdPartyNotices.txt /build/dist/traceviewer/ \
    && node /build/brand/rebrand-index.mjs /build/dist/traceviewer/index.html

FROM python:3.15-slim@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a
RUN pip install --no-cache-dir "cryptography==51.0.1" "psycopg2-binary==2.9.13" "argon2-cffi==25.1.0" "tzdata==2026.6"
WORKDIR /app
# The same version for the server.
ARG DASHBOARD_VERSION=dev
ENV DASHBOARD_VERSION=$DASHBOARD_VERSION
COPY LICENSE NOTICE /app/
COPY dashboard/server.py /app/server.py
COPY dashboard/api_ai.py /app/api_ai.py
COPY dashboard/api_login.py /app/api_login.py
COPY dashboard/api_results.py /app/api_results.py
COPY dashboard/api_runs.py /app/api_runs.py
COPY dashboard/api_settings.py /app/api_settings.py
COPY dashboard/api_sites.py /app/api_sites.py
COPY dashboard/resultqueries.py /app/resultqueries.py
COPY dashboard/localauth.py /app/localauth.py
COPY dashboard/frontend/brand/logo-slogan.svg dashboard/frontend/brand/tb-logo.svg /app/brand/
COPY dashboard/accesslib.py /app/accesslib.py
COPY db/dbmigrate.py /app/dbmigrate.py
COPY db/dataexport.py /app/dataexport.py
COPY db/dashplugins.py /app/dashplugins.py
COPY db/langpack.py /app/langpack.py
COPY db/speclib.py /app/speclib.py
COPY db/configlib.py /app/configlib.py
COPY db/ailib.py /app/ailib.py
COPY db/aiprompts.py /app/aiprompts.py
COPY db/comparelib.py /app/comparelib.py
COPY db/ignorelib.py /app/ignorelib.py
COPY db/rundelete.py /app/rundelete.py
COPY db/monitorlib.py /app/monitorlib.py
COPY db/monitorprobe.py /app/monitorprobe.py
COPY db/noticelib.py /app/noticelib.py
COPY db/pagelib.py /app/pagelib.py
COPY db/pairlib.py /app/pairlib.py
COPY db/versionlib.py /app/versionlib.py
COPY db/wpversionlib.py /app/wpversionlib.py
COPY db/noticemail.py /app/noticemail.py
COPY db/spectemplates.py /app/spectemplates.py
COPY db/spec_templates /app/spec_templates
COPY db/runnerq.py /app/runnerq.py
COPY db/loadlib.py /app/loadlib.py
COPY db/steplib.py /app/steplib.py
COPY db/cloudlib.py /app/cloudlib.py
COPY db/jobseal.py /app/jobseal.py
COPY db/jmximport.py /app/jmximport.py
COPY db/planlib.py /app/planlib.py
COPY db/unattended.py /app/unattended.py
COPY db/newsfeed.py /app/newsfeed.py
COPY db/registerlib.py /app/registerlib.py
COPY db/servicestats.py /app/servicestats.py
COPY db/weeklylib.py /app/weeklylib.py
COPY db/resultexport.py /app/resultexport.py
COPY db/migrations /app/migrations
COPY locales /app/locales
COPY --from=build /build/dist /app/static
EXPOSE 8090
CMD ["python", "server.py"]
