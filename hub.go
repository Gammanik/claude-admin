package main

import (
	"encoding/json"
	"sync"
)

// Hub is the open pages: everything sent goes to each of them.
type Hub struct {
	mu      sync.Mutex
	clients map[chan []byte]bool
}

func newHub() *Hub { return &Hub{clients: map[chan []byte]bool{}} }

func (h *Hub) add() chan []byte {
	h.mu.Lock()
	defer h.mu.Unlock()
	c := make(chan []byte, 4)
	h.clients[c] = true
	return c
}

func (h *Hub) remove(c chan []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.clients, c)
}

func (h *Hub) send(msg []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		select {
		case c <- msg:
		default: // slow client: drop, it gets the next full snapshot
		}
	}
}

func sseMsg(event string, v any) []byte {
	raw, _ := json.Marshal(v)
	return []byte("event: " + event + "\ndata: " + string(raw) + "\n\n")
}
