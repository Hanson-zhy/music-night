package main

// Kugou egress server on the phone (Magisk/KernelSU module side).
//
// The home server sends only the song parameters:
//   POST /resolve?key=...  {hash, album_id, album_audio_id, quality}
// The phone reads its own Kugou app credentials from shared_prefs, builds the
// signed /v5/url request locally, fetches it over the phone network, and
// returns the Kugou JSON response. The server never receives the token and never
// sends a signed request to the phone.

import (
	"context"
	"crypto/md5"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	tokenFile   = "/data/data/com.kugou.android.lite/shared_prefs/token_uid.xml"
	settingFile = "/data/data/com.kugou.android.lite/shared_prefs/setting.xml"
	prefsFile   = "/data/data/com.kugou.android.lite/shared_prefs/com.kugou.android.lite_preferences.xml"

	// The module bundles curl + its shared libraries and a CA bundle, so the
	// phone no longer needs another app's curl. After a reboot the module also
	// overlays /system/bin/curl (served by the wrapper in system/bin).
	moduleDir    = "/data/adb/modules/kugou-egress"
	bundledCurl  = moduleDir + "/bin/curl"
	bundledLib   = moduleDir + "/lib"
	bundledCert  = moduleDir + "/etc/cert.pem"
	fallbackCurl = "/data/adb/ksu/bin/curl"

	liteAppID       = "3116"
	liteSignSalt    = "185672dd44712f60bb1736df5a377e82"
	liteAndroidSalt = "LnT6xpN3khm36zse0QzvmgTZ3waWdRSA"
)

var (
	reTokenHex = regexp.MustCompile(`^[0-9a-f]{64}$`)
	reMid      = regexp.MustCompile(`^[0-9]{20,50}$`)
	reDfid     = regexp.MustCompile(`^[A-Za-z0-9]{16,32}$`)
)

type credentials struct {
	Token  string `json:"token"`
	UserID string `json:"userId"`
	Mid    string `json:"mid"`
	Dfid   string `json:"dfid"`
}

type resolveRequest struct {
	Hash         string `json:"hash"`
	AlbumID      int64  `json:"album_id"`
	AlbumAudioID int64  `json:"album_audio_id"`
	Quality      string `json:"quality"`
}

func md5Hex(s string) string {
	return fmt.Sprintf("%x", md5.Sum([]byte(s)))
}

func prefString(file, key string) (string, error) {
	b, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	re := regexp.MustCompile(`(?s)<string name="` + regexp.QuoteMeta(key) + `">(.*?)</string>`)
	m := re.FindSubmatch(b)
	if m == nil {
		return "", fmt.Errorf("preference %q not found in %s", key, file)
	}
	return html.UnescapeString(string(m[1])), nil
}

func readCredentials() (credentials, error) {
	tokRaw, err := prefString(tokenFile, "key_token_uid")
	if err != nil {
		return credentials{}, err
	}
	var doc struct {
		Token  string          `json:"token"`
		UserID json.RawMessage `json:"userId"`
	}
	if err := json.Unmarshal([]byte(tokRaw), &doc); err != nil {
		return credentials{}, fmt.Errorf("token json: %w", err)
	}
	uid := strings.Trim(strings.TrimSpace(string(doc.UserID)), `"`)
	dfid, err := prefString(settingFile, "key_device_finger_id_date")
	if err != nil {
		return credentials{}, err
	}
	mid, err := prefString(prefsFile, "key_last_select_device_mid-"+uid)
	if err != nil {
		return credentials{}, err
	}
	if !reTokenHex.MatchString(doc.Token) {
		return credentials{}, fmt.Errorf("invalid token format")
	}
	if !reMid.MatchString(mid) {
		return credentials{}, fmt.Errorf("invalid mid format")
	}
	if !reDfid.MatchString(dfid) {
		return credentials{}, fmt.Errorf("invalid dfid format")
	}
	if uid == "" {
		return credentials{}, fmt.Errorf("empty userId")
	}
	return credentials{Token: doc.Token, UserID: uid, Mid: mid, Dfid: dfid}, nil
}

func buildSignedRequest(req resolveRequest, creds credentials) (string, map[string]string, error) {
	hash := strings.ToLower(req.Hash)
	if hash == "" {
		return "", nil, fmt.Errorf("hash required")
	}
	quality := req.Quality
	if quality == "" {
		quality = "flac"
	}
	clienttime := strconv.FormatInt(time.Now().Unix(), 10)

	params := map[string]string{
		"dfid":       creds.Dfid,
		"mid":        creds.Mid,
		"uuid":       "-",
		"appid":      liteAppID,
		"clienttime": clienttime,
		"token":      creds.Token,
		"userid":     creds.UserID,
		// song_url.js dataMap (lite)
		"album_id":       strconv.FormatInt(req.AlbumID, 10),
		"area_code":      "1",
		"hash":           hash,
		"ssa_flag":       "is_fromtrack",
		"version":        "11430",
		"page_id":        "967177915",
		"quality":        quality,
		"album_audio_id": strconv.FormatInt(req.AlbumAudioID, 10),
		"behavior":       "play",
		"pid":            "411",
		"cmd":            "26",
		"pidversion":     "3001",
		"IsFreePart":     "0",
		"ppage_id":       "356753938,823673182,967485191",
		"cdnBackup":      "1",
		"module":         "",
		"clientver":      "11430",
	}
	params["key"] = md5Hex(hash + liteSignSalt + liteAppID + creds.Mid + creds.UserID)

	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var sb strings.Builder
	for _, k := range keys {
		sb.WriteString(k)
		sb.WriteByte('=')
		sb.WriteString(params[k])
	}
	params["signature"] = md5Hex(liteAndroidSalt + sb.String() + liteAndroidSalt)

	q := url.Values{}
	for k, v := range params {
		q.Set(k, v)
	}
	fullURL := "https://gateway.kugou.com/v5/url?" + q.Encode()
	headers := map[string]string{
		"User-Agent": "Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi",
		"x-router":   "trackercdn.kugou.com",
		"dfid":       creds.Dfid,
		"clienttime": clienttime,
		"mid":        creds.Mid,
		"kg-rc":      "1",
		"kg-thash":   "5d816a0",
		"kg-rec":     "1",
		"kg-rf":      "B9EDA08A64250DEFFBCADDEE00F8F25F",
	}
	return fullURL, headers, nil
}

func probeCurl(path string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "--version")
	cmd.Env = os.Environ()
	out, err := cmd.Output()
	return err == nil && strings.Contains(strings.ToLower(string(out)), "curl")
}

func curlInvocation() (string, []string, error) {
	type candidate struct {
		path    string
		bundled bool
	}
	// Prefer a working curl that is already on the phone. The module's
	// bundled curl + libraries are only the fallback.
	cands := []candidate{
		{fallbackCurl, false}, // /data/adb/ksu/bin/curl (existing phone curl)
		{"/system/bin/curl", false},
		{bundledCurl, true}, // module's own curl
	}
	if override := strings.TrimSpace(os.Getenv("KUGOU_CURL")); override != "" {
		cands = append([]candidate{{override, strings.HasPrefix(override, moduleDir)}}, cands...)
	}
	for _, c := range cands {
		st, err := os.Stat(c.path)
		if err != nil || st.IsDir() || st.Mode().Perm()&0111 == 0 {
			continue
		}
		if !probeCurl(c.path) {
			continue
		}
		env := os.Environ()
		if c.bundled {
			env = append(env,
				"LD_LIBRARY_PATH="+bundledLib,
				"CURL_CA_BUNDLE="+bundledCert,
				"SSL_CERT_FILE="+bundledCert,
			)
		}
		return c.path, env, nil
	}
	return "", nil, fmt.Errorf("no working curl (tried %s, /system/bin/curl, %s)", fallbackCurl, bundledCurl)
}

func runCurl(fullURL string, headers map[string]string) ([]byte, error) {
	args := []string{"-sS", "--max-time", "30"}
	for k, v := range headers {
		args = append(args, "-H", k+": "+v)
	}
	args = append(args, fullURL)
	curl, env, err := curlInvocation()
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(curl, args...)
	cmd.Env = env
	out, err := cmd.Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && len(ee.Stderr) > 0 {
			return nil, fmt.Errorf("%s", strings.TrimSpace(string(ee.Stderr)))
		}
		return nil, err
	}
	return out, nil
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func authorized(r *http.Request, auth string) bool {
	got := r.URL.Query().Get("key")
	if len(got) != len(auth) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(auth)) == 1
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8790"
	}
	auth := os.Getenv("KEY")
	if auth == "" {
		log.Fatal("KEY env is required")
	}

	mux := http.NewServeMux()

	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		if !authorized(r, auth) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})

	mux.HandleFunc("/resolve", func(w http.ResponseWriter, r *http.Request) {
		if !authorized(r, auth) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
			return
		}
		raw, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "read body"})
			return
		}
		var req resolveRequest
		if err := json.Unmarshal(raw, &req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad json"})
			return
		}
		creds, err := readCredentials()
		if err != nil {
			log.Printf("credentials error: %v", err)
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		fullURL, headers, err := buildSignedRequest(req, creds)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		out, err := runCurl(fullURL, headers)
		if err != nil {
			log.Printf("kugou fetch error: %v", err)
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		log.Printf("resolve done hash=%s quality=%s bytes=%d", req.Hash, req.Quality, len(out))
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(out)
	})

	srv := &http.Server{
		Addr:              "0.0.0.0:" + port,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      40 * time.Second,
	}
	log.Printf("kugou-egress-server listening on %s", srv.Addr)
	log.Fatal(srv.ListenAndServe())
}
