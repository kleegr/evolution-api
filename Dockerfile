FROM node:24-alpine AS builder

RUN apk update && \
    apk add --no-cache git ffmpeg wget curl bash openssl

LABEL version="2.3.1" description="Api to control whatsapp features through http requests." 
LABEL maintainer="Davidson Gomes" git="https://github.com/DavidsonGomes"
LABEL contact="contato@evolution-api.com"

WORKDIR /evolution

COPY ./package*.json ./
COPY ./tsconfig.json ./
COPY ./tsup.config.ts ./

RUN npm ci --silent

# Kleegr: Baileys rc.9 with contacts' statuses taken in and always answered, notes for our devices
# taken from the own phone only, the secret of its messages kept, and an edit or a delete sent again as what
# it is; each tried with real encryption.
COPY ./kleegr/patch-baileys-*.cjs ./kleegr/test-baileys-status-ack.cjs ./kleegr/test-*.mjs ./kleegr/
COPY ./kleegr/rehearsal/fake-whatsapp.mjs ./kleegr/rehearsal/
RUN node ./kleegr/patch-baileys-status-ack.cjs /evolution/node_modules/baileys && \
    node ./kleegr/patch-baileys-own-phone.cjs /evolution/node_modules/baileys && \
    node ./kleegr/patch-baileys-send-again.cjs /evolution/node_modules/baileys && \
    node ./kleegr/test-baileys-status-ack.cjs /evolution/node_modules/baileys/lib/Socket/messages-recv.js && \
    node ./kleegr/test-statuses-come-in.mjs /evolution && \
    node ./kleegr/test-own-phone.mjs /evolution && \
    node ./kleegr/test-send-again.mjs /evolution

COPY ./src ./src

# Kleegr: check the group refresh guard (old server's group-backoff patch) before building.
COPY ./kleegr/test-group-backoff.cjs ./kleegr/test-status-receipt.cjs ./kleegr/test-status-extras.cjs ./kleegr/test-calls.cjs ./kleegr/
RUN node ./kleegr/test-group-backoff.cjs && node ./kleegr/test-status-receipt.cjs && node ./kleegr/test-status-extras.cjs && node ./kleegr/test-calls.cjs
COPY ./public ./public
COPY ./prisma ./prisma
COPY ./manager ./manager
COPY ./.env.example ./.env
COPY ./runWithProvider.js ./

COPY ./Docker ./Docker

RUN chmod +x ./Docker/scripts/* && dos2unix ./Docker/scripts/*

RUN ./Docker/scripts/generate_database.sh

RUN npm run build

FROM node:24-alpine AS final

RUN apk update && \
    apk add tzdata ffmpeg bash openssl

ENV TZ=America/Sao_Paulo
ENV DOCKER_ENV=true

WORKDIR /evolution

COPY --from=builder /evolution/package.json ./package.json
COPY --from=builder /evolution/package-lock.json ./package-lock.json

COPY --from=builder /evolution/node_modules ./node_modules
COPY --from=builder /evolution/dist ./dist
COPY --from=builder /evolution/prisma ./prisma
COPY --from=builder /evolution/manager ./manager
COPY --from=builder /evolution/public ./public
COPY --from=builder /evolution/.env ./.env
COPY --from=builder /evolution/Docker ./Docker
COPY --from=builder /evolution/runWithProvider.js ./runWithProvider.js
COPY --from=builder /evolution/tsup.config.ts ./tsup.config.ts

ENV DOCKER_ENV=true

EXPOSE 8080

ENTRYPOINT ["/bin/bash", "-c", ". ./Docker/scripts/deploy_database.sh && npm run start:prod" ]
