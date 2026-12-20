FROM node:22-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates socat python3 ripgrep \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g @anthropic-ai/claude-code \
 && npm cache clean --force
USER node
WORKDIR /home/node/work
