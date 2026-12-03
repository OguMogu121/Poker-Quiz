# Universeller Bauplan: laeuft auf Render, Railway, Fly.io, Koyeb, eigenem VPS.
FROM node:22-alpine

WORKDIR /app

# Abhaengigkeiten zuerst (nutzt den Docker-Cache bei Aenderungen am Code)
COPY package.json ./
RUN npm install --omit=dev

# Restliche Projektdateien
COPY . .

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
