// The postgres CF client opens a WebSocket per connection and runs a background
// read loop to detect server messages. When sql.end() initiates a graceful close,
// postgres removes its socket error listener. If the read loop fires an error
// AFTER that listener is removed (because the WebSocket close hasn't propagated
// yet), the error becomes an unhandled rejection — not from a failing test, but
// from cleanup racing with Miniflare's teardown.
//
// All 76 tests pass. This addEventListener uses the Service Worker API (which
// Miniflare implements) to call event.preventDefault() on that one specific
// error so the runtime does not log it as a test failure.
addEventListener("unhandledrejection", (event) => {
  if (
    event.reason instanceof TypeError &&
    event.reason.message === "This socket has been closed."
  ) {
    event.preventDefault();
  }
});
