# -----------------------------
# Stage 1: Builder
# -----------------------------
FROM quay.io/ukhomeofficedigital/hof-nodejs:24.23.0_2-alpine@sha256:5f64eae9c77a3b2ec4ba92efc7706de9ef0da090bdccb138b347a3a0c78641f4 AS builder

USER root
WORKDIR /app

COPY . /app

RUN yarn install --frozen-lockfile --production --ignore-optional --ignore-scripts

# -----------------------------
# Stage 2: Runtime
# -----------------------------
FROM quay.io/ukhomeofficedigital/hof-nodejs:24.23.0_2-alpine@sha256:5f64eae9c77a3b2ec4ba92efc7706de9ef0da090bdccb138b347a3a0c78641f4

USER root

RUN addgroup --system nodejs --gid 998 && \
    adduser --system nodejs --uid 999 --home /app/ && \
    chown -R 999:998 /app/

WORKDIR /app

COPY --from=builder --chown=999:998 /app/node_modules /app/node_modules
COPY --from=builder --chown=999:998 /app/. /app

USER 999

HEALTHCHECK --interval=5m --timeout=3s \
 CMD curl --fail http://localhost:8080 || exit 1

CMD yarn start

EXPOSE 8080
