# The closed room for tests on another machine, see src/far.mjs. Everything a run needs is in here or in the folder of packages,
# as the room itself has no network.
FROM node:22-bookworm
LABEL husky-tests=1
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg poppler-utils tzdata && rm -rf /var/lib/apt/lists/*
# The version mongodb-memory-server 10.3 starts on the Mac as well
RUN curl -fsSLo /tmp/m.tgz https://fastdl.mongodb.org/linux/mongodb-linux-x86_64-debian12-7.0.24.tgz \
 && echo "b798422c3c22b7fe9b2a8d1a8cc99a7c88fc88479ef8891da935a010f20cec18  /tmp/m.tgz" | sha256sum -c - \
 && tar -xzf /tmp/m.tgz -C /usr/local/bin --strip-components=2 --wildcards '*/bin/mongod' && rm /tmp/m.tgz && mongod --version
RUN useradd --uid 10001 --create-home tester && mkdir -p /work/node_modules && chown -R tester:tester /work
ENV LANG=en_US.UTF-8 HOME=/tmp \
 MONGOMS_SYSTEM_BINARY=/usr/local/bin/mongod MONGOMS_DISABLE_POSTINSTALL=1 SENTRYCLI_SKIP_DOWNLOAD=1 \
 npm_config_nodedir=/usr/local npm_config_update_notifier=false NEXT_TELEMETRY_DISABLED=1
USER 10001:10001
WORKDIR /work
