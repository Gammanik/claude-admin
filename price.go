package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// price is USD per million tokens; prices.json in the data dir overrides the defaults.
type price struct {
	In  float64 `json:"in"`
	Out float64 `json:"out"`
}

var defaultPrices = map[string]price{
	"opus":   {In: 5, Out: 25},
	"sonnet": {In: 3, Out: 15},
	"haiku":  {In: 1, Out: 5},
}

func loadPrices(dataDir string) map[string]price {
	p := map[string]price{}
	for k, v := range defaultPrices {
		p[k] = v
	}
	if raw, err := os.ReadFile(filepath.Join(dataDir, "prices.json")); err == nil {
		var over map[string]price
		if json.Unmarshal(raw, &over) == nil {
			for k, v := range over {
				p[k] = v
			}
		}
	}
	return p
}

func costUSD(model string, u usage, prices map[string]price) float64 {
	m := strings.ToLower(model)
	pr, ok := price{}, false
	for fam, v := range prices {
		if strings.Contains(m, fam) {
			pr, ok = v, true
			break
		}
	}
	if !ok {
		pr = prices["sonnet"]
	}
	return (float64(u.In)*pr.In + float64(u.CacheWrite)*pr.In*1.25 + float64(u.CacheRead)*pr.In*0.1 + float64(u.Out)*pr.Out) / 1e6
}
