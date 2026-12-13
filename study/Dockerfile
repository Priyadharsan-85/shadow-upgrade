# A disposable environment for the upgrade study: it clones other projects and
# runs their install and tests, so it should not run on your own machine.
#
#   docker build -f study/Dockerfile -t shadow-study .
#   docker run --rm -v "$PWD/study:/study" shadow-study
#
# Reads /study/projects.json; writes /study/cases.json, /study/results.md and
# /study/results.json. See docs/study.md.
FROM node:24-bookworm

WORKDIR /shadow-upgrade
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY jest.js ./
COPY src ./src
COPY scripts ./scripts
COPY study/run-in-container.sh ./study/run-in-container.sh
RUN npm run build

# pnpm and yarn for projects that use them, at the version their packageManager
# field names, through corepack (part of Node 24), without asking to download.
RUN corepack enable pnpm yarn
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

# The projects run as an unprivileged user, in a work folder inside the container.
# Repositories mounted from the host belong to another user; git only reads them.
RUN git config --system --add safe.directory '*' && mkdir /work && chown node:node /work
USER node
ENTRYPOINT ["sh", "/shadow-upgrade/study/run-in-container.sh"]
