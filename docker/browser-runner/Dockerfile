# Runner image: one ephemeral container per application.
# PW_VERSION must equal the exact playwright-core version in the repo's package.json
# (checked by docker/browser-runner/pin.test.ts).
FROM node:22-bookworm-slim

ARG PW_VERSION=1.56.1
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      xvfb x11vnc python3-websockify tini fonts-liberation fonts-noto-color-emoji ca-certificates curl \
 && npx --yes playwright-core@${PW_VERSION} install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm \
 && chmod -R a+rX /ms-playwright

RUN groupadd -g 10001 runner && useradd -u 10001 -g 10001 -m -d /tmp/home -s /usr/sbin/nologin runner

COPY entrypoint.sh /opt/entrypoint.sh
COPY cdp-guard.mjs /opt/cdp-guard.mjs
RUN chmod 0755 /opt/entrypoint.sh

ENV HOME=/tmp/home RUNNER_MAX_SECONDS=3600
USER 10001:10001
EXPOSE 6080 9223
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/entrypoint.sh"]
