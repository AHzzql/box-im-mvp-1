FROM node:18.19.0-alpine AS build
WORKDIR /src
COPY im-web/package.json im-web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY im-web/ ./
ARG VITE_APP_WS_URL=ws://127.0.0.1:18084/im
RUN npm run build

FROM node:24-alpine AS mobile
WORKDIR /mobile
COPY im-uniapp/package.json im-uniapp/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund
COPY im-uniapp/ ./
ARG VITE_APP_WS_URL=ws://127.0.0.1:18084/im
RUN npm run build:h5

FROM mobile AS native
RUN npm run build:app

FROM scratch AS native-output
COPY --from=native /mobile/dist/build/app/ /

FROM nginx:stable-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/dist/ /usr/share/nginx/html/
COPY --from=mobile /mobile/dist/build/h5/ /usr/share/nginx/html/h5/
