FROM node:26-bookworm
RUN npm install -g pnpm@12.11.2 @jdxcode/mise@2026.12.3 && mise --version && mkdir /app /opt/incident-pnpm-store && chown node:node /app /opt/incident-pnpm-store
USER node
ENV APP_PNPM_STORE=/opt/incident-pnpm-store APP_PNPM_CACHE=/app/.cache
WORKDIR /app
COPY --chown=node:node shop-deps/ shop-deps/
RUN cd shop-deps && XDG_CACHE_HOME="$APP_PNPM_CACHE" pnpm install --frozen-lockfile --ignore-scripts --store-dir "$APP_PNPM_STORE" && rm -rf node_modules
COPY --chown=node:node Makefile package*.json ./
RUN make setup
COPY --chown=node:node . .
RUN mkdir -p var && ln -s "$APP_PNPM_STORE" var/pnpm-store && ln -s "$APP_PNPM_CACHE" var/pnpm-cache
ENV MOCK_GITHUB_HOST=test HOST=0.0.0.0 PORT=8080 npm_config_offline=true
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=2s --retries=10 CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1))"]
CMD ["make", "start"]
