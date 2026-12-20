BIN ?= $(HOME)/.local/bin

build:
	go build -o suparagent .

check: build
	go vet . && go test ./...

dev:
	go run . serve --dev --addr 127.0.0.1:4318

install: build
	mkdir -p $(BIN) && cp suparagent $(BIN)/suparagent
	$(BIN)/suparagent install-hooks --write
	@echo "installed: $(BIN)/suparagent — run it and open http://127.0.0.1:4317"

.PHONY: build check dev install
