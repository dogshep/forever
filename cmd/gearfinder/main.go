// The sim's API without the website: the engine tools/gear_finder runs. It serves the requests of sim/web the gear
// finder sends, on the same routes and in the same messages, so either program can be its engine.
package main

import (
	"crypto/rand"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	_ "net/http/pprof"
	"os"
	"sync"
	"time"

	"github.com/wowsims/forever/sim"
	"github.com/wowsims/forever/sim/core"
	"github.com/wowsims/forever/sim/core/bulk"
	"github.com/wowsims/forever/sim/core/proto"
	"github.com/wowsims/forever/sim/core/simsignals"
	googleProto "google.golang.org/protobuf/proto"
)

// Set at build time.
var Version = "development"

// A run no one polls for this long is aborted.
const pollTimeout = 5 * time.Minute

func main() {
	host := flag.String("host", "localhost:3334", "address to serve on")
	untilStdinCloses := flag.Bool("until-stdin-closes", false, "stop when stdin closes, which it does when the program that started this one ends")
	flag.Parse()
	if *untilStdinCloses {
		go func() {
			io.Copy(io.Discard, os.Stdin)
			os.Exit(0)
		}()
	}
	sim.RegisterAll()

	handle("/raidSim", core.RunRaidSim)
	handle("/computeStats", core.ComputeStats)
	handle("/abortById", func(request *proto.AbortRequest) *proto.AbortResponse {
		return &proto.AbortResponse{RequestId: request.RequestId, WasTriggered: simsignals.AbortById(request.RequestId)}
	})
	handleAsync("/raidSimAsync", core.RunRaidSimConcurrentAsync)
	handleAsync("/bulkSimAsync", bulk.BulkSimAsync)
	handle("/asyncProgress", pollRun)
	http.HandleFunc("/version", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, "{\"version\":%q,\"engine\":\"gearfinder\"}", Version)
	})

	fmt.Printf("gearfinder engine %s on http://%s\n", Version, *host)
	log.Fatal(http.ListenAndServe(*host, nil))
}

// message is a pointer to the proto message T.
type message[T any] interface {
	*T
	googleProto.Message
}

// Serves a route that answers with a message, or with no content where run returns nil.
func handle[Req any, PReq message[Req], Res any, PRes message[Res]](route string, run func(PReq) PRes) {
	http.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
		request := PReq(new(Req))
		if !read(w, r, request) {
			return
		}
		response := run(request)
		if response == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		write(w, response)
	})
}

// Serves a route that starts a run and answers with the progress id to poll it by.
func handleAsync[Req any, PReq message[Req]](route string, start func(PReq, chan *proto.ProgressMetrics, string)) {
	http.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
		request := PReq(new(Req))
		if !read(w, r, request) {
			return
		}
		requestId := r.URL.Query().Get("requestId")
		progress := make(chan *proto.ProgressMetrics, 100)
		start(request, progress, requestId)
		write(w, &proto.AsyncAPIResult{ProgressId: follow(progress, requestId)})
	})
}

func read(w http.ResponseWriter, r *http.Request, request googleProto.Message) bool {
	body, err := io.ReadAll(r.Body)
	if err == nil {
		err = googleProto.Unmarshal(body, request)
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return false
	}
	return true
}

func write(w http.ResponseWriter, response googleProto.Message) {
	body, err := googleProto.Marshal(response)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/x-protobuf")
	w.Write(body)
}

type run struct {
	latest   *proto.ProgressMetrics
	lastPoll time.Time
}

var (
	runsMu sync.Mutex
	runs   = map[string]*run{}
)

// Keeps the latest message of a run for its polls, and returns the id they name it by. The run is dropped once its
// final message is read, or a timeout after its last poll.
func follow(progress chan *proto.ProgressMetrics, requestId string) string {
	id := rand.Text()
	followed := &run{latest: &proto.ProgressMetrics{}, lastPoll: time.Now()}
	runsMu.Lock()
	runs[id] = followed
	runsMu.Unlock()

	go func() {
		check := time.NewTicker(pollTimeout / 10)
		defer check.Stop()
		for {
			select {
			case latest, open := <-progress:
				if !open {
					progress = nil // Blocks from here on, so only the ticker is left.
					continue
				}
				runsMu.Lock()
				followed.latest = latest
				runsMu.Unlock()
			case <-check.C:
				runsMu.Lock()
				_, kept := runs[id]
				abandoned := time.Since(followed.lastPoll) > pollTimeout
				if abandoned && progress == nil {
					delete(runs, id)
				}
				runsMu.Unlock()
				if progress == nil && (!kept || abandoned) {
					return
				}
				if abandoned {
					simsignals.AbortById(requestId)
				}
			}
		}
	}()
	return id
}

func pollRun(request *proto.AsyncAPIResult) *proto.ProgressMetrics {
	runsMu.Lock()
	defer runsMu.Unlock()
	followed, ok := runs[request.ProgressId]
	if !ok {
		return nil
	}
	followed.lastPoll = time.Now()
	if core.IsFinalProgress(followed.latest) {
		delete(runs, request.ProgressId)
	}
	return followed.latest
}
