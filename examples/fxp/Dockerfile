## *Builder*
#
# Pinned by digest, so two builds of one commit are identical. Refresh it with:
#   docker buildx imagetools inspect node:24.24.0-alpine3.25 --format '{{.Manifest.Digest}}'
FROM node:24.24.0-alpine3.25@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS builder

## The compiler toolchain belongs to the build stage alone.
RUN apk add --no-cache python3 build-base

WORKDIR /opt/app

## Copy basic files for installing dependencies
COPY tsconfig.json package.json package-lock.json /opt/app/
COPY src /opt/app/src

RUN npm ci --ignore-scripts

## Build the app
RUN npm run build

## Production dependencies only, built in the stage that holds the toolchain.
RUN npm ci --omit=dev --ignore-scripts


## *Application*
FROM node:24.24.0-alpine3.25@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4

WORKDIR /opt/app

## No git, no compiler, no make in the runtime image.
COPY --from=builder --chown=node:node /opt/app/node_modules ./node_modules
COPY --chown=node:node package.json package-lock.json* /opt/app/
COPY --from=builder --chown=node:node /opt/app/dist/ ./dist/
#uncomment if you are adding custom apis
# COPY --from=builder --chown=node:node /opt/app/src/api-spec ./src/api-spec

## Expose any application ports
EXPOSE 3003 3004

## Readiness is the probe that interrogates dependencies; liveness is /health.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:3004/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

## Never uid 0: a container breakout should not commence from root.
USER node

CMD [ "npm" , "start" ]
