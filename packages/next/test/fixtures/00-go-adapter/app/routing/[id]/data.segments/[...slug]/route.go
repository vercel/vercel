package route

import (
	"encoding/json"
	"net/http"
)

func GET(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"runtime": "neighbor-go", "id": r.PathValue("id"), "slug": r.PathValue("slug"),
	})
}
