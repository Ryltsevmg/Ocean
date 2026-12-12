FROM alpine:3.23 AS build
WORKDIR /tmp
RUN wget -q -O frp.tgz https://github.com/fatedier/frp/releases/download/v0.72.1/frp_0.72.1_linux_amd64.tar.gz && \
    echo "2cd1ea94ad059d457d52a74a5346fa7807ed196187405e834f5547df20ee4394  frp.tgz" | sha256sum -c - && \
    tar -xzf frp.tgz frp_0.72.1_linux_amd64/frps

FROM nginx:stable-alpine
COPY --from=build /tmp/frp_0.72.1_linux_amd64/frps /usr/local/bin/frps
COPY nginx.conf frps.toml start.sh /opt/relay/
COPY offline.html offline.js logo.svg /opt/relay/_relay/
USER nginx
EXPOSE 8080 7443
ENTRYPOINT ["/bin/sh", "/opt/relay/start.sh"]
