# Ocean `ocean serve` image, built from the npm package @ocean/ocean
# rather than the Desktop Linux tarball: that tarball is a manual
# (workflow_dispatch) artifact retained for seven days, not a release input.
# The image content is the registry's package for OCEAN_VERSION; nothing is built
# from the checkout.
FROM node:24-bookworm-slim
# Required: the published version to install, e.g. --build-arg OCEAN_VERSION=1.1.3.
ARG OCEAN_VERSION
# npm install runs inside the build without credentials, so the registry must serve the
# package unauthenticated. NPM_REGISTRY optionally names such a registry: a base URL over
# https (plain http only for a loopback registry) without credentials, query, or fragment,
# because build arguments are recorded in the image history. Unset, it is the public npm
# registry, which must carry the version. The same policy is validated by
# scripts/verify-docker-image.ts before any docker call.
ARG NPM_REGISTRY=https://registry.npmjs.org
RUN node -e 'let u; try { u = new URL(process.argv[1]) } catch { console.error("NPM_REGISTRY must be a registry URL"); process.exit(1) } const h = u.hostname; const loopback = h === "localhost" || h === "[::1]" || (h.startsWith("127.") && require("node:net").isIP(h) === 4); if ((u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) || u.username || u.password || u.search || u.hash) { console.error("NPM_REGISTRY must be https, or http only for a loopback registry, without credentials, query, or fragment"); process.exit(1) }' "$NPM_REGISTRY" \
  && if [ -z "$OCEAN_VERSION" ]; then echo 'OCEAN_VERSION build argument is required, e.g. --build-arg OCEAN_VERSION=1.1.3' >&2; exit 1; fi \
  && npm install --global --registry "$NPM_REGISTRY" "@ocean/ocean@${OCEAN_VERSION}" && npm cache clean --force
# The base image ships uid/gid 1000 as `node`; rename it so the runtime account
# matches the `ocean` service account the remote-host cookbook documents.
RUN usermod --login ocean --home /home/ocean --move-home node && groupmod --new-name ocean node \
  && install -d -o ocean -g ocean -m 0700 /state /workspace
ENV OCEAN_HOME=/state
VOLUME ["/state"]
WORKDIR /workspace
USER ocean
ENTRYPOINT ["ocean"]
CMD ["serve"]
