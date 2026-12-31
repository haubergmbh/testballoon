# Ingest: takes the results of the runner and writes them to the database. Standard library and psycopg2 only.
FROM python:3.15-alpine@sha256:13776e2caf0d34b5e76aedb7cec8682d4912b694e2cfda15ec7391124c1d211b
RUN pip install --no-cache-dir "psycopg2-binary==2.9.13" "cryptography==51.0.1"
# Build context = repo root (shared db/ migrations).
COPY LICENSE NOTICE /app/
COPY ingest/app.py /app/app.py
COPY db/dbmigrate.py /app/dbmigrate.py
COPY db/dataexport.py /app/dataexport.py
COPY db/dashplugins.py /app/dashplugins.py
COPY db/langpack.py /app/langpack.py
COPY db/speclib.py /app/speclib.py
COPY db/configlib.py /app/configlib.py
# For plugin services that connect to an address a user has entered.
COPY db/ailib.py /app/ailib.py
COPY db/pagelib.py /app/pagelib.py
COPY db/runnerq.py /app/runnerq.py
COPY db/loadlib.py /app/loadlib.py
COPY db/steplib.py /app/steplib.py
COPY db/ignorelib.py /app/ignorelib.py
COPY db/rundelete.py /app/rundelete.py
COPY db/servicestats.py /app/servicestats.py
COPY db/migrations /app/migrations
WORKDIR /app
EXPOSE 8080
# Release tag for the status page.
ARG SERVICE_VERSION=dev
ENV SERVICE_VERSION=$SERVICE_VERSION
CMD ["python", "app.py"]
