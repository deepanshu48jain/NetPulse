FROM node:22-alpine AS dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S netpulse && adduser -S netpulse -G netpulse
COPY --from=dependencies /app/node_modules ./node_modules
COPY --chown=netpulse:netpulse package*.json ./
COPY --chown=netpulse:netpulse src ./src
COPY --chown=netpulse:netpulse public ./public
COPY --chown=netpulse:netpulse views ./views
USER netpulse
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["npm", "start"]
