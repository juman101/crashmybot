FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY tsconfig.json ./
COPY public ./public
COPY src ./src
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 4310
CMD ["node", "--import", "tsx", "src/index.ts"]
